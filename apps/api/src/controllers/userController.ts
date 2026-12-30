import type { Request, Response } from "express";
import mongoose from "mongoose";
import { normalizeProfileFields, fontUploadUrlSchema, usernameSchema, type BadgeSettings, type UpdateAppearanceInput } from "@commune/shared";
import { UserBlock } from "../models/InteractionBlock.js";
import { blockId, pairBlocks, pairScope, personalDenial, requirePair } from "../services/interactionAccess.js";
import { locked } from "../services/writeLocks.js";
import { Follow } from "../models/Follow.js";
import { Notification } from "../models/Notification.js";
import { emitToUsers } from "../services/realtime.js";
import { User } from "../models/User.js";
import { Post } from "../models/Post.js";
import { accountRestriction } from "../services/restrictions.js";
import { onlineUsers } from "../services/realtime.js";
import { notify } from "../services/notificationService.js";
import { deleteFontIfUnused, deleteUploadIfUnused } from "../services/uploadService.js";
import { deleteFrameImage, saveFrameImage } from "../services/avatarFrame.js";
import { badRequest, conflict, forbidden, notFound } from "../utils/errors.js";
import { toProfileDTO, toAccountUser } from "../utils/serializers.js";
import { sendPostPage } from "./postController.js";
import { canViewMusic, listProfileMusic } from "../services/musicService.js";

/** Usernames are case-insensitive, so lookups use the same collation as the unique index. */
export async function findByUsername(raw: string | undefined, includeProfile = false) {
  const parsed = usernameSchema.safeParse(raw);
  if (!parsed.success) throw notFound("User not found");
  const query = User.findOne({ username: parsed.data }).collation({ locale: "en", strength: 2 });
  if (includeProfile) query.select("+badges +hiddenBadgeIds +details +profileStatus");
  const user = await query.lean();
  if (!user || user.deletionExpiresAt || user.anonymizedAt) throw notFound("User not found");
  return user;
}

export async function onlineProfiles(req: Request, res: Response) {
  const usernames = typeof req.query.usernames === "string" ? req.query.usernames.split(",") : [];
  if (!usernames.length || usernames.length > 50 || usernames.some((name) => !usernameSchema.safeParse(name).success)) {
    throw badRequest("Invalid profile IDs");
  }
  const people = await User.find({ username: { $in: usernames }, deletionExpiresAt: null, anonymizedAt: null })
    .collation({ locale: "en", strength: 2 }).select("username banned accountRestriction").lean();
  const available = people.filter((person) => !accountRestriction(person));
  const online = await onlineUsers(available.map((person) => String(person._id)));
  res.json({ online: available.filter((person) => online.has(String(person._id))).map((person) => person.username.toLowerCase()) });
}

async function buildProfile(user: Awaited<ReturnType<typeof findByUsername>>, viewerId: string) {
  const [followerCount, followingCount, follows, followedBy, online, blocks] = await Promise.all([
    Follow.countDocuments({ following: user._id }),
    Follow.countDocuments({ follower: user._id }),
    Follow.exists({ follower: viewerId, following: user._id }),
    Follow.exists({ follower: user._id, following: viewerId, requestDeclined: { $ne: true } }),
    onlineUsers([user._id.toString()]),
    pairBlocks(viewerId, user._id),
  ]);
  const owner = String(user._id) === viewerId;
  const hidden = new Set(user.hiddenBadgeIds);
  const badges = user.badges?.filter(b => owner || !hidden.has(b.id));
  const status = user.profileStatus;
  const expired = status?.expiresAt && status.expiresAt.getTime() <= Date.now();
  if (expired) {
    // Remove expired text on read, without touching a replacement saved during the lookup.
    await User.updateOne({ _id: user._id, "profileStatus.expiresAt": status.expiresAt },
      { $unset: { profileStatus: 1 } }, { timestamps: false });
  }
  const birthday = user.details?.birthday;
  return {
    details: user.details && {
      fields: normalizeProfileFields(user.details.fields ?? {}), links: user.details.links ?? [], extra: user.details.extra,
      birthday: birthday?.date ? {
        date: owner || birthday.showYear ? birthday.date : birthday.date.slice(5),
        showYear: !!birthday.showYear,
      } : undefined,
    },
    status: status && !expired
      ? { text: status.text, expiresAt: status.expiresAt?.toISOString() ?? null } : undefined,
    badges,
    hiddenBadgeIds: owner ? user.hiddenBadgeIds : undefined,
    ...toProfileDTO(user, { followerCount, followingCount }, Boolean(follows), Boolean(followedBy), owner),
    online: !accountRestriction(user) && online.has(user._id.toString()),
    ...(blocks.length ? { interactionDenied: personalDenial, blockedByMe: blocks.some(block => String(block.blocker) === viewerId) } : {}) };
}

export async function me(req: Request, res: Response) {
  const user = await User.findById(req.userId).lean();
  if (!user) throw notFound("User not found");
  res.json(toAccountUser(user));
}

export async function getMusicSettings(req: Request, res: Response) {
  res.set("Cache-Control", "private, no-store");
  const user = await User.findById(req.userId).select("musicLibraryVisibility showNowPlaying").lean();
  if (!user) throw notFound("User not found");
  res.json({ visibility: user.musicLibraryVisibility ?? "everyone", showNowPlaying: user.showNowPlaying ?? true });
}

export async function updateMusicSettings(req: Request, res: Response) {
  res.set("Cache-Control", "private, no-store");
  const changes = {
    ...(req.body.visibility !== undefined && { musicLibraryVisibility: req.body.visibility }),
    ...(req.body.showNowPlaying !== undefined && { showNowPlaying: req.body.showNowPlaying }),
  };
  const user = await User.findByIdAndUpdate(req.userId, changes, { new: true, runValidators: true }).lean();
  if (!user) throw notFound("User not found");
  void emitToUsers([req.userId!], "music:privacy");
  res.json({ visibility: user.musicLibraryVisibility ?? "everyone", showNowPlaying: user.showNowPlaying ?? true });
}

export async function userMusic(req: Request, res: Response) {
  res.set("Cache-Control", "private, no-store");
  const owner = await findByUsername(req.params.username);
  const viewerId = req.userId!;
  if (!await canViewMusic(owner, viewerId)) {
    res.json({ status: "hidden" });
    return;
  }
  res.json(await listProfileMusic(owner._id.toString(), viewerId, res.locals.query.cursor));
}

/** Updates the supplied profile fields. A null avatarUrl removes the avatar. */
export async function updateMe(req: Request, res: Response) {
  const settings: BadgeSettings | undefined = req.body.badgeSettings;
  const existing = await User.findById(req.userId).select(settings ? "avatarUrl bannerUrl badges" : "avatarUrl bannerUrl").lean();
  if (!existing) throw notFound("User not found");

  const update: Record<string, unknown> = {};
  if (req.body.displayName !== undefined) update.displayName = req.body.displayName;
  if (req.body.bio !== undefined) update.bio = req.body.bio;
  if (req.body.bannerUrl !== undefined) update.bannerUrl = req.body.bannerUrl;
  if (req.body.details !== undefined) update.details = req.body.details;
  if (req.body.status !== undefined) {
    const status = req.body.status;
    update.profileStatus = status && {
      text: status.text,
      expiresAt: status.minutes === null ? null : new Date(Date.now() + status.minutes * 60_000),
    };
  }
  if (req.body.avatarUrl !== undefined) update.avatarUrl = req.body.avatarUrl;

  const options = { new: true, runValidators: true };
  const required = new Set(settings?.hidden);
  if (settings) {
    if (settings.nickname) required.add(settings.nickname);
    const owned = new Map(existing.badges?.map(b => [b.id, b]));
    if ([...required].some(id => !owned.has(id))) throw badRequest("Значок недоступен. Обновите профиль.");
    update.hiddenBadgeIds = [...new Set(settings.hidden)];
    if (settings.nickname) update.nicknameBadge = owned.get(settings.nickname);
    else update.$unset = { nicknameBadge: 1 };
  }
  // Recheck ownership in the write so a concurrent revocation always wins.
  const user = required.size
    ? await User.findOneAndUpdate({ _id: req.userId, "badges.id": { $all: [...required] } }, update, options).lean()
    : await User.findByIdAndUpdate(req.userId, update, options).lean();
  if (!user) throw notFound("User not found");

  // Remove the old photo from disk once nothing references it.
  if (existing.avatarUrl && existing.avatarUrl !== user.avatarUrl) {
    await deleteUploadIfUnused(existing.avatarUrl);
  }
  if (existing.bannerUrl && existing.bannerUrl !== user.bannerUrl) {
    await deleteUploadIfUnused(existing.bannerUrl);
  }
  res.json(toAccountUser(user));
}

export async function updateAppearance(req: Request, res: Response) {
  const { appearance, avatarFrame, profileAppearanceVisibility, hideProfileFonts } = req.body as UpdateAppearanceInput;
  const update: Record<string, unknown> = {};
  if (appearance?.backgroundUrl !== undefined) update["appearance.backgroundUrl"] = appearance.backgroundUrl;
  if (appearance?.primaryColor !== undefined) update["appearance.primaryColor"] = appearance.primaryColor;
  if (appearance?.accentColor !== undefined) update["appearance.accentColor"] = appearance.accentColor;
  if (appearance?.windowOpacity !== undefined) update["appearance.windowOpacity"] = appearance.windowOpacity;
  if (appearance?.font !== undefined) {
    if (fontUploadUrlSchema.safeParse(appearance.font).success &&
        !appearance.font?.startsWith(`/uploads/${req.userId}-`)) {
      throw badRequest("Invalid font file");
    }
    update["appearance.font"] = appearance.font;
  }
  if (req.file && !avatarFrame) throw badRequest("Не выбрана рамка.");
  if (!req.file && avatarFrame?.effect === "none" && !avatarFrame.imageId) throw badRequest("Выберите изображение рамки.");
  const retain = req.file ? undefined : avatarFrame?.imageId;
  const uploaded = req.file ? await saveFrameImage(req.file.buffer) : undefined;
  const savedFrame = uploaded && avatarFrame ? { ...avatarFrame, imageId: uploaded } : avatarFrame;
  if (savedFrame !== undefined) update.avatarFrame = savedFrame;
  if (profileAppearanceVisibility !== undefined) update.profileAppearanceVisibility = profileAppearanceVisibility;
  if (hideProfileFonts !== undefined) update.hideProfileFonts = hideProfileFonts;

  const options = { returnDocument: "before", runValidators: true } as const;
  const fields = "appearance.backgroundUrl appearance.font avatarFrame.imageId";
  // A client can retain its current image, never attach someone else's or restore a removed one.
  const previous = await (retain || uploaded
    ? User.findOneAndUpdate({
        _id: req.userId, deletionExpiresAt: null, anonymizedAt: null,
        ...(retain && { "avatarFrame.imageId": retain }),
      }, { $set: update }, options)
    : User.findByIdAndUpdate(req.userId, { $set: update }, options)
  ).select(fields).lean().catch(async (error: unknown) => {
    // A lost acknowledgement may mean the write actually succeeded.
    if (uploaded && !await User.exists({ _id: req.userId, "avatarFrame.imageId": uploaded })) {
      await deleteFrameImage(uploaded);
    }
    throw error;
  });
  if (uploaded && !previous) await deleteFrameImage(uploaded);
  if (retain && !previous) throw conflict("Рамка изменилась. Обновите страницу.");
  if (!previous) throw notFound("User not found");

  if (avatarFrame !== undefined && previous.avatarFrame?.imageId !== savedFrame?.imageId) {
    await deleteFrameImage(previous.avatarFrame?.imageId);
  }
  if (appearance?.backgroundUrl !== undefined && previous.appearance?.backgroundUrl !== appearance.backgroundUrl) {
    await deleteUploadIfUnused(previous.appearance?.backgroundUrl);
  }
  if (appearance?.font !== undefined && previous.appearance?.font !== appearance.font) {
    await deleteFontIfUnused(previous.appearance?.font);
  }
  res.json({ appearance, avatarFrame: savedFrame, profileAppearanceVisibility, hideProfileFonts });
}

export async function getProfile(req: Request, res: Response) {
  const user = await findByUsername(req.params.username, true);
  res.set("Cache-Control", "private, no-store");
  res.json(await buildProfile(user, req.userId!));
}

export async function userPosts(req: Request, res: Response) {
  const user = await findByUsername(req.params.username);
  const showHidden = String(user._id) === req.userId || req.userRole === "admin" || req.userRole === "moderator";
  await sendPostPage(req, res, { author: user._id, community: null, ...(!showHidden && { hideAuthor: { $ne: true } }) }, { id: user.pinnedPost, canPin: String(user._id) === req.userId });
}

export async function pinPost(req: Request, res: Response) {
  const user = await findByUsername(req.params.username);
  if (String(user._id) !== req.userId) throw forbidden("You cannot pin posts on this profile");
  if (!mongoose.isValidObjectId(req.params.id)) throw badRequest("Invalid post ID");
  const post = await Post.findOne({ _id: req.params.id, author: user._id, ...(req.method !== "DELETE" && { community: null }), moderationState: { $nin: ["hidden", "removed", "withdrawn"] } }).select("_id").lean();
  if (!post) throw notFound("Post not found");
  if (req.method === "DELETE") await User.updateOne({ _id: user._id, pinnedPost: post._id }, { $unset: { pinnedPost: 1 } });
  else await User.updateOne({ _id: user._id }, { $set: { pinnedPost: post._id } });
  res.status(204).end();
}

async function notifyNewFollow(user: mongoose.Types.ObjectId, actor: string) {
  const reverse = await Follow.exists({ follower: user, following: actor });
  await notify({ user, actor, type: "follow", ...(reverse && { friendRequestAccepted: true }) });
}

/** Toggles following. Returns the updated profile so the UI can refresh counts in one step. */
export async function toggleFollow(req: Request, res: Response) {
  const user = await findByUsername(req.params.username, true);
  if (user._id.toString() === req.userId) throw badRequest("You can't follow yourself");

  await locked([pairScope(req.userId, user._id)], async () => {
    await requirePair(req.userId!, user._id);
    const removed = await Follow.findOneAndDelete({ follower: req.userId, following: user._id });
    if (!removed) {
      try {
        await Follow.create({ follower: req.userId, following: user._id });
        await notifyNewFollow(user._id, req.userId!);
      } catch (err) {
        // A concurrent request already created the follow; treat as success.
        if ((err as { code?: number }).code !== 11000) throw err;
      }
    }
    void emitToUsers([user._id, req.userId!], "music:privacy");
    res.json(await buildProfile(user, req.userId!));
  });
}

/** Idempotent creation; the unique pair index arbitrates concurrent inserts. */
export async function follow(req: Request, res: Response) {
  const user = await findByUsername(req.params.username, true);
  if (user._id.toString() === req.userId) throw badRequest("You can't follow yourself");
  await locked([pairScope(req.userId, user._id)], async () => {
    await requirePair(req.userId!, user._id);
    try {
      await Follow.create({ follower: req.userId, following: user._id });
      await notifyNewFollow(user._id, req.userId!);
      void emitToUsers([user._id, req.userId!], "music:privacy");
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
    }
    res.json(await buildProfile(user, req.userId!));
  });
}

export async function unfollow(req: Request, res: Response) {
  const user = await findByUsername(req.params.username, true);
  await Follow.findOneAndDelete({ follower: req.userId, following: user._id });
  void emitToUsers([user._id, req.userId!], "music:privacy");
  res.json(await buildProfile(user, req.userId!));
}

export async function blockUser(req: Request, res: Response) {
  const me = req.userId!;
  const target = await findByUsername(req.params.username, true);
  const other = String(target._id);
  if (me === other) throw badRequest("You can't block yourself");
  await locked([pairScope(me, other)], async () => {
    const _id = blockId(me, other);
    const pairs = [{ follower: me, following: other }, { follower: other, following: me }];
    if (req.method === "DELETE") {
      // Finish the relationship cleanup even if a previous block request failed partway.
      if (await UserBlock.exists({ _id })) await Follow.deleteMany({ $or: pairs });
      await UserBlock.deleteOne({ _id });
    } else {
      await UserBlock.updateOne({ _id }, { $setOnInsert: { blocker: me, blocked: other } }, { upsert: true });
      await Follow.deleteMany({ $or: pairs });
      await Notification.deleteMany({ type: "follow", $or: [{ user: me, actor: other }, { user: other, actor: me }] });
    }
    await emitToUsers([me, other], "notification:new");
    await emitToUsers([me, other], "interaction:changed", { peerIds: [me, other] });
    res.json(await buildProfile(target, me));
  });
}
export async function listBlockedUsers(req: Request, res: Response) {
  const after = typeof req.query.after === "string" ? req.query.after : undefined;
  const rows = await UserBlock.find({ blocker: req.userId, ...(after ? { _id: { $gt: after } } : {}) }).sort({ _id: 1 }).limit(51).lean();
  const blocks = rows.slice(0, 50);
  const users = await User.find({ _id: { $in: blocks.map(b => b.blocked) } }).select("username displayName avatarUrl").lean();
  res.json({ items: users.map(u => ({ id: String(u._id), username: u.username, displayName: u.displayName, avatarUrl: u.avatarUrl })), nextCursor: rows.length > 50 ? blocks.at(-1)!._id : null });
}

export async function declineFriendRequest(req: Request, res: Response) {
  const sender = await findByUsername(req.params.username);
  if (String(sender._id) === req.userId) throw badRequest("You can't follow yourself");
  if (await Follow.exists({ follower: req.userId, following: sender._id })) throw forbidden("Friend request has already been accepted");
  await Follow.updateOne({ follower: sender._id, following: req.userId }, { $set: { requestDeclined: true } });
  await Notification.deleteMany({ user: req.userId, actor: sender._id, type: "follow", friendRequestAccepted: { $ne: true } });
  await emitToUsers([req.userId!, sender._id], "notification:new");
  res.status(204).end();
}
