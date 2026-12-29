import type { Request, Response } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { Comment } from "../models/Comment.js";
import { Post } from "../models/Post.js";
import { FrameReport } from "../models/FrameReport.js";
import { locked } from "../services/writeLocks.js";
import { deleteFrameImage } from "../services/avatarFrame.js";
import { Report } from "../models/Report.js";
import { CommentReport as CommentReportModel, commentReportTarget } from "../models/CommentReport.js";
import { Wallpaper, WallpaperReport } from "../models/Wallpaper.js";
import { User } from "../models/User.js";
import { moderationEvent, visibleContent } from "../models/moderationFields.js";
import { badRequest, conflict, forbidden, notFound } from "../utils/errors.js";
import { accountRestriction, publishingRestriction } from "../services/restrictions.js";
import { changeContent, pendingContentReview } from "../services/moderationService.js";
import { disconnectUser } from "../services/realtime.js";
import { loadPostMusic } from "../services/postMusic.js";
import { loadReadablePostAuthor, readablePostFilter } from "../services/postAccess.js";
import { getObject } from "../services/storageService.js";
import { Readable } from "node:stream";
import { uploadUrlSchema, wallpaperHideAuthorRoles } from "@commune/shared";

const CommentReport = CommentReportModel as unknown as typeof Report;
const reason = z.string().trim().min(1).max(500);
const kind = z.enum(["post", "comment", "wallpaper"]);
const state = z.enum(["published", "hidden", "removed"]);
const measure = z.enum([
  "warning",
  "publishing",
  "permanentPublishing",
  "temporary",
  "permanent",
  "liftPublishing",
  "liftAccount",
]);
const cursor = z
  .string()
  .regex(/^[a-f0-9]{24}$/i)
  .optional();

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw badRequest("Invalid input");
  return result.data;
}

function id(value: unknown) {
  return new Types.ObjectId(parse(cursor.unwrap(), value));
}

function actor(req: Request) {
  return { id: req.userId!, role: req.userRole! };
}

async function readablePostIds(userId: string | undefined, ids: string[]) {
  if (!ids.length) return new Set<string>();
  const found = await Post.distinct("_id", { _id: { $in: ids }, ...await readablePostFilter(userId) });
  return new Set(found.map(String));
}

function ownHiddenContentFilter(userId: string) {
  return {
    ...pendingContentReview,
    $expr: { $and: [
      { $eq: [{ $arrayElemAt: ["$moderationEvents.actor", -1] }, userId] },
      { $eq: [{ $arrayElemAt: ["$moderationEvents.actorRole", -1] }, "juniorModerator"] },
      { $eq: [{ $arrayElemAt: ["$moderationEvents.action", -1] }, "hidden"] },
    ] },
  };
}

export async function listContent(req: Request, res: Response) {
  const query = parse(
    z.object({ kind: z.enum(["all", "post", "comment", "wallpaper"]).default("all"), cursor: z.string().regex(/^\d{1,16}_[a-f0-9]{24}_(post|comment|wallpaper)$/i).optional(), target: cursor, review: z.literal("pending").optional() }),
    req.query,
  );
  const junior = req.userRole === "juniorModerator";
  if (junior && (query.kind === "all" || !query.target || query.cursor || query.review)) {
    throw forbidden("Junior moderators can only view content they hid for review");
  }
  const filter = {
    ...(!query.target && { moderationState: { $in: ["hidden", "removed", "withdrawn"] } }),
    ...(query.target && { _id: id(query.target) }),
    ...(junior && ownHiddenContentFilter(req.userId!)),
    ...(query.review && pendingContentReview),
  };
  const selectedKind = query.kind;
  const marker = query.cursor?.split("_");
  const markerTime = marker ? new Date(Number(marker[0])) : undefined;
  if (markerTime && Number.isNaN(markerTime.getTime())) throw badRequest("Invalid cursor");
  async function sortedContent(model: typeof Post | typeof Comment | typeof Wallpaper, type: "post" | "comment" | "wallpaper") {
    const rows = await model.aggregate([
      { $match: { ...filter, ...(!query.review && !query.target && { moderationReviewPending: { $ne: true } }) } },
      { $addFields: { moderationOrder: { $ifNull: [
        { $max: { $map: { input: { $filter: { input: { $ifNull: ["$moderationEvents", []] }, as: "event", cond: { $in: ["$$event.action", ["hidden", "removed", "withdrawn"]] } } }, as: "event", in: "$$event.time" } } },
        { $ifNull: ["$purgedAt", "$createdAt"] },
      ] } } },
      ...(markerTime ? [{ $match: { $or: [
        { moderationOrder: { $lt: markerTime } },
        { moderationOrder: markerTime, _id: { $lt: id(marker![1]) } },
        ...(type < marker![2]! ? [{ moderationOrder: markerTime, _id: id(marker![1]) }] : []),
      ] } }] : []),
      { $sort: { moderationOrder: -1, _id: -1 } },
      { $limit: 31 },
      { $project: {
        content: 1, moderationState: 1, moderationReviewPending: 1, purgedAt: 1, deletionPending: 1,
        author: junior ? { $cond: ["$hideAuthor", "$$REMOVE", "$author"] } : 1,
        createdAt: 1, imageUrl: 1, imageUrls: 1, musicTrackIds: 1, poll: 1, post: 1, name: 1, moderationOrder: 1,
        hiddenReason: { $cond: [{ $eq: ["$moderationState", "hidden"] }, { $arrayElemAt: ["$moderationEvents.reason", -1] }, "$$REMOVE"] },
        ...(!junior && { hiddenById: { $cond: [
          { $and: [{ $eq: ["$moderationState", "hidden"] }, "$moderationReviewPending"] },
          { $arrayElemAt: ["$moderationEvents.actor", -1] }, "$$REMOVE",
        ] } }),
        ...(query.review && { reviewEventId: { $arrayElemAt: ["$moderationEvents._id", -1] } }),
      } },
    ]);
    await model.populate(rows, {
      path: "author", select: "username displayName avatarUrl avatarFrame role",
      match: { deletionExpiresAt: null, anonymizedAt: null },
    });
    return rows.map((row) => ({ ...row, ...(type === "wallpaper" && row.purgedAt ? { imageUrl: undefined } : {}), kind: type }));
  }
  const groups = await Promise.all([
    (selectedKind === "all" || selectedKind === "post")
      ? sortedContent(Post, "post")
      : [],
    (selectedKind === "all" || selectedKind === "comment")
      ? sortedContent(Comment, "comment")
      : [],
    (selectedKind === "all" || selectedKind === "wallpaper")
      ? sortedContent(Wallpaper, "wallpaper")
      : [],
  ]);
  const rows = groups.flat().sort((a, b) => b.moderationOrder.getTime() - a.moderationOrder.getTime() || String(b._id).localeCompare(String(a._id)) || b.kind.localeCompare(a.kind));
  const items = rows.slice(0, 30);
  const hiderIds = [...new Set(items.map((row) => row.hiddenById).filter((value) => typeof value === "string" && Types.ObjectId.isValid(value)))];
  const [music, hiders] = await Promise.all([
    loadPostMusic(items.filter((row) => row.kind !== "wallpaper")),
    hiderIds.length ? User.find({ _id: { $in: hiderIds }, deletionExpiresAt: null, anonymizedAt: null })
      .select("username displayName").lean() : [],
  ]);
  const hidersById = new Map(hiders.map(({ _id, username, displayName }) => [String(_id), { username, displayName }]));
  const canPin = await readablePostIds(req.userId, req.userRole === "admin" ? items.flatMap((row) =>
    row.kind === "post" && (!row.moderationState || row.moderationState === "published") ? [String(row._id)] : [],
  ) : []);
  res.json({
    items: items.map(({ hiddenById, ...row }) => ({
      ...row,
      hiddenBy: hidersById.get(hiddenById),
      musicAttachments: music.get(String(row._id)) ?? [],
      ...(row.kind === "post" && canPin.has(String(row._id)) && { canPinPost: true }),
    })),
    nextCursor: rows.length > 30 ? `${rows[29]!.moderationOrder.getTime()}_${rows[29]!._id}_${rows[29]!.kind}` : null,
  });
}

export async function reviewCount(_req: Request, res: Response) {
  const counts = await Promise.all([Post.countDocuments(pendingContentReview), Comment.countDocuments(pendingContentReview), Wallpaper.countDocuments(pendingContentReview)]);
  res.json({ count: counts.reduce((total, count) => total + count, 0) });
}

export async function contentImage(req: Request, res: Response) {
  const index = Number(req.params.index);
  if (!Number.isInteger(index) || index < 0 || index > 9) throw notFound("Image not found");
  const targetKind = parse(kind, req.params.kind);
  const targetId = id(req.params.id);
  const junior = req.userRole === "juniorModerator";
  const reportId = junior && targetKind === "wallpaper" ? parse(cursor, req.query.report) : undefined;
  const reportedWallpaper = reportId && await WallpaperReport.exists({ _id: id(reportId), wallpaper: targetId });
  const access = junior && !reportedWallpaper ? ownHiddenContentFilter(req.userId!) : {};
  const post = targetKind === "post"
    ? await Post.findOne({ _id: targetId, ...access }).select("imageUrl imageUrls").lean()
    : targetKind === "comment" ? await Comment.findOne({ _id: targetId, ...access }).select("imageUrls").lean()
      : await Wallpaper.findOne({ _id: targetId, ...access, ...(junior && { purgedAt: null }) }).select("imageUrl").lean();
  if (!post) throw notFound("Post not found");
  const images = "imageUrls" in post && post.imageUrls?.length ? post.imageUrls : "imageUrl" in post && post.imageUrl ? [post.imageUrl] : [];
  const image = images[index];
  if (!image || !uploadUrlSchema.safeParse(image).success) throw notFound("Image not found");
  let object;
  try {
    object = await getObject("uploads/" + image.split("/").pop());
  } catch (error) {
    if (error instanceof Error && ["NoSuchKey", "NotFound"].includes(error.name)) throw notFound("Image not found");
    throw error;
  }
  if (!object.Body) throw notFound("Image not found");
  res.set("Cache-Control", "private, no-store");
  if (object.ContentType) res.type(object.ContentType);
  Readable.fromWeb(object.Body.transformToWebStream() as unknown as import("node:stream/web").ReadableStream).pipe(res);
}

export async function moderateContent(req: Request, res: Response) {
  const input = parse(z.object({ state, reason, reportId: cursor, reviewEventId: cursor }), req.body);
  const targetKind = parse(kind, req.params.kind);
  const targetId = id(req.params.id);
  const junior = req.userRole === "juniorModerator";
  if (input.reviewEventId && (junior || input.state === "removed" || input.reportId))
    throw forbidden("Only senior moderators can decide a pending content review");
  if (junior && input.state !== "hidden")
    throw forbidden("Junior moderators can only hide content");
  if (input.reportId) {
    const model: typeof Report = targetKind === "post" ? Report : targetKind === "comment" ? CommentReport : WallpaperReport as unknown as typeof Report;
    if (!(await model.exists({ _id: id(input.reportId), ...(junior && { status: targetKind === "wallpaper" ? { $in: ["open", null] } : "open" }), ...(targetKind === "wallpaper" ? { wallpaper: targetId } : targetKind === "comment" ? commentReportTarget(targetId) : { post: targetId }) })))
      throw notFound("Report not found");
  }
  if (targetKind === "wallpaper" && input.state === "hidden") {
    const wallpaper = await Wallpaper.findOne({ _id: targetId, ...(junior && !input.reportId && visibleContent) }).select("author").lean();
    if (!wallpaper) throw notFound("Content not found");
    const author = await User.findById(wallpaper.author).select("role").lean();
    if (!author || !wallpaperHideAuthorRoles(req.userRole).includes(author.role ?? "user"))
      throw forbidden("Cannot moderate this account");
  } else if (junior) {
    let authorId;
    if (targetKind === "post") {
      authorId = input.reportId ? (await Post.findById(targetId).select("author").lean())?.author
        : await loadReadablePostAuthor(String(targetId), req.userId!);
    } else if (targetKind === "comment") {
      const comment = await Comment.findOne({ _id: targetId, ...(!input.reportId && visibleContent) }).select("author post").lean();
      if (comment && !input.reportId) await loadReadablePostAuthor(String(comment.post), req.userId!);
      authorId = comment?.author;
    }
    if (!authorId) throw notFound("Content not found");
    const author = await User.findById(authorId).select("role").lean();
    if (!author || String(authorId) === req.userId || (author.role ?? "user") !== "user")
      throw forbidden("Cannot moderate this account");
  }
  await changeContent(
    targetKind,
    String(targetId),
    input.state,
    actor(req),
    input.reason,
    input.reportId,
    input.reviewEventId,
  );
  res.status(204).end();
}

async function listFrameReports(query: { status: string; report?: string; cursor?: string }) {
  const rows = await FrameReport.find({
    ...(query.status !== "all" && { status: query.status }),
    ...(query.report ? { _id: id(query.report) } : query.cursor && { _id: { $lt: id(query.cursor) } }),
  }).select("-moderationEvents").sort({ _id: -1 }).limit(31)
    .populate("reporter", "username displayName avatarUrl avatarFrame")
    .populate<{ author: { _id: Types.ObjectId; avatarFrame?: { imageId?: string } } | null }>("author", "username displayName role avatarUrl avatarFrame")
    .lean();
  return rows.map(row => ({
    ...row, kind: "frame" as const, current: row.author?.avatarFrame?.imageId === row.imageId,
  }));
}

export async function listReports(req: Request, res: Response) {
  const query = parse(
    z.object({
      kind: z.enum(["all", "post", "comment", "wallpaper", "frame"]).default("all"),
      status: z.enum(["all", "open", "resolved", "dismissed"]).default("open"),
      report: cursor,
      cursor,
    }),
    req.query,
  );
  const kinds = query.kind === "all" ? (["post", "comment", "wallpaper"] as const) : query.kind === "frame" ? [] : [query.kind];
  await Promise.all(
    kinds
      .map(async (reportKind) => {
        const reports: typeof Report = reportKind === "post" ? Report : reportKind === "comment" ? CommentReport : WallpaperReport as unknown as typeof Report;
        const targets = reportKind === "post" ? Post : reportKind === "comment" ? Comment : Wallpaper;
        const pending = await reports.aggregate([
          { $match: { status: reportKind === "wallpaper" ? { $in: ["open", null] } : "open" } },
          ...(reportKind === "comment" ? [{ $set: { comment: { $ifNull: ["$comment", "$post"] } } }] : []),
          {
            $lookup: {
              from: targets.collection.name,
              localField: reportKind === "wallpaper" ? "wallpaper" : reportKind === "comment" ? "comment" : "post",
              foreignField: "_id",
              as: "target",
            },
          },
          { $unwind: "$target" },
          { $match: { "target.moderationState": { $in: ["hidden", "removed", "withdrawn"] } } },
          { $match: { $nor: [{ "target.moderationState": "hidden", "target.moderationReviewPending": true }] } },
          { $project: { event: { $arrayElemAt: ["$target.moderationEvents", -1] } } },
        ]);
        for (const entry of pending) {
          const event = entry.event;
          await reports.updateOne(
            { _id: entry._id, status: reportKind === "wallpaper" ? { $in: ["open", null] } : "open" },
            {
              $set: {
                status: "resolved",
                resolvedAt: event?.time ?? new Date(),
                ...(Types.ObjectId.isValid(event?.actor) && { resolvedBy: event.actor }),
                decision: event?.reason ?? "Материал был скрыт или удалён",
              },
            },
          );
        }
      }),
  );
  const groups = await Promise.all(
    kinds.map(async (reportKind) => {
      const model: typeof Report =
        reportKind === "post"
          ? Report
          : reportKind === "comment"
            ? CommentReport
            : (WallpaperReport as unknown as typeof Report);
      const statusFilter =
        reportKind === "wallpaper" && query.status === "open"
          ? { $in: ["open", null] }
          : query.status;
      const rows = await model
        .find({
          ...(query.status !== "all" && { status: statusFilter }),
          ...(query.report ? { _id: id(query.report) } : query.cursor && { _id: { $lt: id(query.cursor) } }),
        })
        .select("-moderationEvents")
        .sort({ _id: -1 })
        .limit(31)
        .populate("reporter", "username displayName avatarUrl avatarFrame")
        .lean();
      const items = await Promise.all(
        rows.map(async (row) => {
          const wallpaperId = (row as typeof row & { wallpaper?: Types.ObjectId }).wallpaper;
          const commentId = (row as typeof row & { comment?: Types.ObjectId }).comment ?? row.post;
          const target =
            reportKind === "post"
              ? await Post.findById(row.post)
                  .select("author content imageUrl imageUrls poll createdAt moderationState purgedAt deletionPending moderationReviewPending")
                  .lean()
              : reportKind === "comment"
                ? await Comment.findById(commentId)
                    .select("author content imageUrls post createdAt moderationState purgedAt deletionPending moderationReviewPending")
                    .lean()
                : await Wallpaper.findById(wallpaperId)
                    .select("author name imageUrl createdAt moderationState purgedAt deletionPending moderationReviewPending")
                    .lean();
          const authorId = target?.author ?? row.snapshot?.author;
          const author =
            authorId &&
            (await User.findById(authorId)
              .select("username displayName role avatarUrl avatarFrame")
              .lean());
          return {
            ...row,
            post: reportKind === "wallpaper" ? wallpaperId : reportKind === "comment" ? commentId : row.post,
            kind: reportKind,
            target: reportKind === "wallpaper" && target && "purgedAt" in target && target.purgedAt ? { ...target, imageUrl: undefined } : target,
            author,
          };
        }),
      );
      return items;
    }),
  );
  const frames = query.kind === "all" || query.kind === "frame" ? await listFrameReports(query) : [];
  const merged = [...groups.flat(), ...frames].sort((a, b) => String(b._id).localeCompare(String(a._id)));
  const page = merged.slice(0, 30);
  const readable = await readablePostIds(req.userId, page.flatMap((row) =>
    row.kind === "post" && row.target && (!row.target.moderationState || row.target.moderationState === "published")
      ? [String(row.post)] : [],
  ));
  res.json({
    items: page.map((row) => row.kind === "post" && readable.has(String(row.post))
      ? { ...row, ...(row.author && { canOpenPost: true }), ...(req.userRole === "admin" && { canPinPost: true }) }
      : row),
    nextCursor: merged.length > 30 ? String(merged[29]!._id) : null,
  });
}

async function decideFrameReport(req: Request, res: Response) {
  const input = parse(z.object({ status: z.enum(["resolved", "dismissed", "remove"]), reason }), req.body);
  const who = actor(req);
  const reportId = id(req.params.id);
  const report = await FrameReport.findById(reportId).lean();
  if (!report) throw notFound();
  await locked(["frame:" + report.imageId], async () => {
    const open = { _id: reportId, status: "open" };
    const remove = input.status === "remove";
    if (remove) {
      if (!await FrameReport.exists(open)) throw conflict("Жалоба уже рассмотрена.");
      const roles = who.role === "admin" ? ["user", "juniorModerator", "moderator"] : ["user", "juniorModerator"];
      if (String(report.author) === who.id) throw forbidden();
      const changed = await User.updateOne({
        _id: report.author, role: { $in: roles }, "avatarFrame.imageId": report.imageId,
      }, {
        $unset: { avatarFrame: 1 },
        $inc: { moderationRevision: 1 },
        $push: { moderationEvents: moderationEvent(who.id, who.role, "removeFrame", input.reason, { reportId: String(reportId) }) },
      });
      if (!changed.matchedCount) throw conflict("Рамка или права изменились. Обновите страницу.");
      await deleteFrameImage(report.imageId);
    }
    const status = input.status === "remove" ? "resolved" : input.status;
    // Each decision needs its own event ID for the moderation history cursor.
    const reports = remove
      ? await FrameReport.find({ imageId: report.imageId, status: "open" }).select("_id").lean()
      : [report];
    type StoredReport = Omit<NonNullable<typeof report>, "moderationEvents"> & {
      moderationEvents: ReturnType<typeof moderationEvent>[];
    };
    const updated = await FrameReport.bulkWrite<StoredReport>(reports.map(({ _id }) => ({
      updateOne: {
        filter: { _id, status: "open" as const },
        update: {
          $set: { status, resolvedBy: new Types.ObjectId(who.id), resolvedAt: new Date(), decision: input.reason },
          $push: { moderationEvents: moderationEvent(who.id, who.role, status, input.reason) },
        },
      },
    })));
    if (!updated.matchedCount) throw conflict("Жалоба уже рассмотрена.");
  });
  res.status(204).end();
}

export async function decideReport(req: Request, res: Response) {
  if (req.params.kind === "frame") return decideFrameReport(req, res);
  const reportKind = parse(z.enum(["post", "comment", "wallpaper"]), req.params.kind);
  const model: typeof Report =
    reportKind === "post"
      ? Report
      : reportKind === "comment"
        ? CommentReport
        : (WallpaperReport as unknown as typeof Report);
  const input = parse(z.object({ status: z.enum(["resolved", "dismissed"]), reason }), req.body);
  const who = actor(req);
  const reportId = id(req.params.id);
  const open = await model.findOne({ _id: reportId, status: reportKind === "wallpaper" ? { $in: ["open", null] } : "open" }).lean();
  if (open) {
    const target = open as typeof open & { comment?: Types.ObjectId; wallpaper?: Types.ObjectId };
    const pending = reportKind === "post" ? await Post.exists({ _id: target.post, ...pendingContentReview })
      : reportKind === "comment" ? await Comment.exists({ _id: target.comment ?? target.post, ...pendingContentReview })
        : await Wallpaper.exists({ _id: target.wallpaper, ...pendingContentReview });
    if (pending) throw conflict("Confirm hiding or restore the content before deciding this report");
  }
  const report = await model.updateOne(
    {
      _id: reportId,
      status: reportKind === "wallpaper" ? { $in: ["open", null] } : "open",
    },
    {
      $set: {
        status: input.status,
        resolvedBy: who.id,
        resolvedAt: new Date(),
        decision: input.reason,
      },
      $push: { moderationEvents: moderationEvent(who.id, who.role, input.status, input.reason) },
    },
  );
  if (!report.matchedCount) throw conflict("Report has already been decided");
  res.status(204).end();
}

export async function listUsers(req: Request, res: Response) {
  const query = parse(z.object({ q: z.string().trim().max(75).default(""), cursor }), req.query);
  const search = query.q.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
  const junior = req.userRole === "juniorModerator";
  const users = await User.find({
    ...(junior && { role: { $in: ["user", null] } }),
    ...(query.cursor && { _id: { $lt: id(query.cursor) } }),
    ...(search && {
      $or: [
        { username: { $regex: search, $options: "i" } },
        { displayName: { $regex: search, $options: "i" } },
        ...(!junior && /^[a-f0-9]{24}$/i.test(query.q) ? [{ _id: id(query.q) }] : []),
      ],
    }),
  })
    .select(
      "username displayName role avatarUrl avatarFrame banned accountRestriction publishingRestriction",
    )
    .sort({ _id: -1 })
    .limit(31)
    .lean();
  res.json({
    items: users.slice(0, 30).map((user) => ({
      _id: user._id,
      username: user.username,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      avatarFrame: user.avatarFrame,
      role: user.role,
      accountRestriction: accountRestriction(user),
      publishingRestriction: publishingRestriction(user),
    })),
    nextCursor: users.length > 30 ? String(users[29]!._id) : null,
  });
}

export async function getUser(req: Request, res: Response) {
  const junior = req.userRole === "juniorModerator";
  const user = await User.findOne({ _id: id(req.params.id), ...(junior && { role: { $in: ["user", null] } }) })
    .select("username displayName role avatarUrl avatarFrame banned accountRestriction publishingRestriction moderationEvents")
    .lean();
  if (!user) throw notFound("User not found");
  const publishing = publishingRestriction(user);
  res.json({
    _id: user._id,
    username: user.username,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    avatarFrame: user.avatarFrame,
    role: user.role,
    accountRestriction: accountRestriction(user),
    publishingRestriction: publishing,
    ...(junior && { canLiftPublishing: ownsPublishingRestriction(publishing, user.moderationEvents, req.userId!) }),
    warnings: junior ? [] : activeWarnings(user.moderationEvents ?? []).map(({ _id, reason, time }) => ({ _id, reason, time })),
  });
}

function ownsPublishingRestriction(
  restriction: ReturnType<typeof publishingRestriction>,
  events: ReadonlyArray<{ action: string; actor: string; reason: string; until?: Date | null }> | null | undefined,
  actorId: string,
) {
  if (!restriction || !events) return false;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    if (event.action === "liftPublishing") return false;
    if (event.action === "publishing" || event.action === "permanentPublishing") {
      return event.actor === actorId &&
        event.reason === restriction.reason &&
        event.until?.getTime() === restriction.until?.getTime();
    }
  }
  return false;
}

function activeWarnings(events: Array<{ _id: Types.ObjectId; action: string; warningId?: string | null; reason: string; time: Date }>) {
  const removed = new Set(events.filter((event) => event.action === "liftWarning").map((event) => event.warningId));
  return events.filter((event) => event.action === "warning" && !removed.has(String(event._id)));
}

export async function liftWarning(req: Request, res: Response) {
  const input = parse(z.object({ reason }), req.body);
  const who = actor(req);
  const targetId = id(req.params.id);
  const warningId = id(req.params.warningId);
  const target = await User.findById(targetId).select("role").lean();
  if (!target) throw notFound("User not found");
  if (String(targetId) === who.id || target.role === "admin" ||
      (who.role === "moderator" && target.role === "moderator")) {
    throw forbidden("Cannot moderate this account");
  }
  const result = await User.updateOne({
    _id: targetId, role: target.role,
    moderationEvents: { $elemMatch: { _id: warningId, action: "warning" } },
    $nor: [{ moderationEvents: { $elemMatch: { action: "liftWarning", warningId: String(warningId) } } }],
  }, {
    $inc: { moderationRevision: 1 },
    $push: { moderationEvents: moderationEvent(who.id, who.role, "liftWarning", input.reason, { warningId: String(warningId) }) },
  });
  if (!result.matchedCount) throw conflict("Warning was already removed or account changed");
  res.status(204).end();
}

export async function applyMeasure(req: Request, res: Response) {
  const input = parse(
    z.object({ action: measure, reason, minutes: z.number().int().min(1).max(525600).optional() }),
    req.body,
  );
  const who = actor(req);
  const junior = who.role === "juniorModerator";
  const publishing = input.action === "publishing" || input.action === "permanentPublishing";
  const liftPublishing = input.action === "liftPublishing";
  if (junior && !publishing && !liftPublishing) throw forbidden("Junior moderators can only moderate publishing");
  const targetId = id(req.params.id);
  const target = await User.findById(targetId)
    .select("role banned accountRestriction publishingRestriction moderationRevision" + (junior && liftPublishing ? " moderationEvents" : ""))
    .lean();
  if (!target) throw notFound("User not found");
  if (
    String(targetId) === who.id ||
    target.role === "admin" ||
    (who.role === "moderator" && target.role === "moderator") ||
    (junior && (target.role ?? "user") !== "user")
  ) {
    throw forbidden("Cannot moderate this account");
  }
  const existing = accountRestriction(target);
  const activePublishing = publishingRestriction(target);
  if (junior && publishing && activePublishing) throw conflict("Publishing is already restricted");
  if (input.action === "permanentPublishing" && input.minutes !== undefined) throw badRequest("Indefinite restrictions have no duration");
  const permanent = Boolean(existing && !existing.until);
  if (
    who.role !== "admin" &&
    (input.action === "permanent" ||
      (permanent && ["liftAccount", "temporary"].includes(input.action)))
  ) {
    throw forbidden("Admins only");
  }
  const timed = input.action === "temporary" || input.action === "publishing";
  if (timed && !input.minutes) throw badRequest("Duration is required");
  const until = timed ? new Date(Date.now() + input.minutes! * 60000) : undefined;
  const restriction = { reason: input.reason, until: until ?? null };
  const sets: Record<string, unknown> = {};
  const clears: Record<string, 1> = {};
  const accountBan = input.action === "temporary" || input.action === "permanent";
  if (accountBan) {
    sets.accountRestriction = restriction;
    sets.banned = false;
  } else if (publishing) sets.publishingRestriction = restriction;
  else if (input.action === "liftAccount") {
    if (!existing) throw conflict("No active account restriction");
    sets.banned = false;
    clears.accountRestriction = 1;
  } else if (liftPublishing) {
    if (!activePublishing) throw conflict("No active publishing restriction");
    if (junior && !ownsPublishingRestriction(activePublishing, target.moderationEvents, who.id))
      throw forbidden("You can only lift your own publishing restrictions");
    clears.publishingRestriction = 1;
  }
  const updated = await User.updateOne(
    {
      _id: targetId,
      role: target.role,
      moderationRevision: target.moderationRevision ?? { $in: [null, 0] },
    },
    {
      $set: sets,
      $unset: clears,
      $inc: { moderationRevision: 1, ...(accountBan && { sessionVersion: 1 }) },
      $push: {
        moderationEvents: moderationEvent(who.id, who.role, input.action, input.reason, { until }),
      },
    },
  );
  if (!updated.matchedCount) throw conflict("Account changed. Refresh and try again.");
  if (accountBan) await disconnectUser(String(targetId));
  res.status(204).end();
}

export async function changeRole(req: Request, res: Response) {
  const input = parse(z.object({ role: z.enum(["user", "juniorModerator", "moderator"]), reason }), req.body);
  const who = actor(req);
  if (who.role !== "admin" && input.role === "moderator") throw forbidden("Admins only");
  const from = input.role === "juniorModerator" ? ["user", null]
    : input.role === "moderator" ? ["user", null, "juniorModerator"]
    : who.role === "admin" ? ["juniorModerator", "moderator"] : ["juniorModerator"];
  const targetId = id(req.params.id);
  if (String(targetId) === who.id) throw forbidden("Cannot change your own role");
  const result = await User.updateOne(
    { _id: targetId, role: { $in: from } },
    {
      $set: { role: input.role },
      $inc: { moderationRevision: 1 },
      $push: {
        moderationEvents: moderationEvent(who.id, who.role, "role:" + input.role, input.reason),
      },
    },
  );
  if (!result.matchedCount) throw conflict("Account role changed or cannot be edited");
  res.status(204).end();
}

export async function history(req: Request, res: Response) {
  const query = parse(
    z.object({
      user: cursor,
      target: cursor,
      cursor,
      actor: z.string().trim().max(32).optional(),
      action: z.string().max(32).optional(),
      from: z.iso.datetime().optional(),
      to: z.iso.datetime().optional(),
    }),
    req.query,
  );
  const junior = req.userRole === "juniorModerator";
  if (junior && (query.user || query.actor || (query.action && query.action !== "hidden"))) {
    throw forbidden("Junior moderators can only view their own content hides");
  }
  const actor =
    query.actor &&
    (await User.findOne({ username: query.actor.replace(/^@/, "") })
      .collation({ locale: "en", strength: 2 })
      .select("_id")
      .lean());
  if (query.actor && !actor) return res.json({ items: [], nextCursor: null });
  const target = query.user ?? query.target;
  const targets = target ? { _id: id(target) } : {};
  const sources = junior ? ([["post", Post], ["comment", Comment], ["wallpaper", Wallpaper]] as const) : query.user
    ? ([["user", User]] as const)
    : ([
        ["user", User],
        ["post", Post],
        ["comment", Comment],
        ["wallpaper", Wallpaper],
        ["postReport", Report],
        ["commentReport", CommentReport],
        ["wallpaperReport", WallpaperReport],
        ["frameReport", FrameReport],
      ] as const);
  const groups = await Promise.all(
    sources.map(async ([kind, model]) => {
      const rows = await model.aggregate([
        {
          $match: {
            ...targets,
            ...(junior
              ? { moderationEvents: { $elemMatch: { actor: req.userId!, actorRole: "juniorModerator", action: "hidden" } } }
              : !target && { "moderationEvents.0": { $exists: true } }),
          },
        },
        { $unwind: "$moderationEvents" },
        {
          $match: {
            ...(query.cursor && { "moderationEvents._id": { $lt: id(query.cursor) } }),
            ...(junior && {
              "moderationEvents.actor": req.userId!,
              "moderationEvents.actorRole": "juniorModerator",
              "moderationEvents.action": "hidden",
            }),
            ...(!junior && actor && { "moderationEvents.actor": String(actor._id) }),
            ...(!junior && (query.action || req.userRole !== "admin") && {
              "moderationEvents.action": {
                ...(query.action && { $eq: query.action }),
                ...(req.userRole !== "admin" && { $not: /^role:/ }),
              },
            }),
            ...((query.from || query.to) && {
              "moderationEvents.time": {
                ...(query.from && { $gte: new Date(query.from) }),
                ...(query.to && { $lte: new Date(query.to) }),
              },
            }),
          },
        },
        { $sort: { "moderationEvents._id": -1 } },
        { $limit: 31 },
        { $project: { _id: 0, target: "$_id", event: "$moderationEvents" } },
      ]);
      return rows.map((row) => ({ ...row, kind }));
    }),
  );
  const rows = groups.flat().sort((a, b) => String(b.event._id).localeCompare(String(a.event._id)));
  const page = rows.slice(0, 30);
  const accountIds = new Set<string>();
  for (const row of page) {
    accountIds.add(row.event.actor);
    if (row.kind === "user") accountIds.add(String(row.target));
  }
  const accounts = await User.find({ _id: { $in: [...accountIds] } })
    .select("username deletionExpiresAt anonymizedAt")
    .lean();
  const accountsById = new Map(accounts.map((account) => [String(account._id), account]));
  res.json({
    items: page.map((row) => {
      const targetAccount = row.kind === "user" ? accountsById.get(String(row.target)) : undefined;
      return {
        ...row,
        actorName: accountsById.get(row.event.actor)?.username,
        targetUsername: targetAccount && !targetAccount.deletionExpiresAt && !targetAccount.anonymizedAt
          ? targetAccount.username
          : undefined,
      };
    }),
    nextCursor: rows.length > 30 ? String(page[29].event._id) : null,
  });
}

export async function ownNotices(req: Request, res: Response) {
  const user = await User.findById(req.userId)
    .select("moderationEvents publishingRestriction")
    .lean();
  const warnings = activeWarnings(user?.moderationEvents ?? [])
    .reverse()
    .map(({ _id, reason, time }) => ({ _id, reason, time }));
  res.json({ warnings, publishing: user ? publishingRestriction(user) : null });
}
