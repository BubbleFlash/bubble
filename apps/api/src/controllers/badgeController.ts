import type { Request, Response } from "express";
import { createBadgeSchema, MAX_IMAGE_BYTES } from "@commune/shared";
import sharp from "sharp";
import { Badge } from "../models/Badge.js";
import { User } from "../models/User.js";
import { badRequest, notFound } from "../utils/errors.js";
import { detectImageType } from "../utils/images.js";

function id(value: unknown) {
  if (typeof value !== "string" || !/^[a-f0-9]{24}$/.test(value)) throw badRequest("Некорректный ID");
  return value;
}

function recipient(req: Request) {
  return { _id: id(req.params.userId), anonymizedAt: null, deletionExpiresAt: null };
}

export async function create(req: Request, res: Response) {
  const input = createBadgeSchema.safeParse(req.body);
  if (!input.success) throw badRequest("Введите подпись до 200 символов");
  const file = req.file;
  if (!file || file.size > MAX_IMAGE_BYTES || !detectImageType(file.buffer)) throw badRequest("Выберите изображение до 10 МБ");
  const icon = await sharp(file.buffer, { limitInputPixels: 12_000_000 })
    .rotate().resize(96, 96, { fit: "contain", background: "#00000000" })
    .webp({ quality: 92 }).toBuffer().catch(() => null);
  if (!icon) throw badRequest("Не удалось прочитать изображение. Максимум 12 Мп.");
  const badge = await Badge.create({ ...input.data, icon });
  res.status(201).json({ id: String(badge._id), caption: badge.caption });
}

export async function icon(req: Request, res: Response) {
  const badge = await Badge.findOne({ _id: id(req.params.id), deleting: { $ne: true } }).select("icon");
  if (!badge) throw notFound();
  res.set("Cache-Control", "public, max-age=31536000, immutable").type("image/webp").send(badge.icon);
}

export async function list(req: Request, res: Response) {
  const filter = req.query.cursor ? { _id: { $lt: id(req.query.cursor) } } : {};
  const rows = await Badge.find(filter).sort({ _id: -1 }).limit(51).select("+deleting").lean();
  const items = rows.slice(0, 50).map(row => ({ id: String(row._id), caption: row.caption, deleting: row.deleting || undefined }));
  res.json({ items, nextCursor: rows.length > 50 ? items[49]!.id : null });
}

export async function owned(req: Request, res: Response) {
  const user = await User.findOne(recipient(req)).select("badges").lean();
  if (!user) throw notFound();
  res.json(user.badges ?? []);
}

export async function grant(req: Request, res: Response) {
  const badge = await Badge.findOne({ _id: id(req.params.id), deleting: { $ne: true } }).lean();
  if (!badge) throw notFound();
  const result = await User.updateOne(recipient(req), {
    $addToSet: { badges: { id: String(badge._id), caption: badge.caption } },
  });
  if (!result.matchedCount) throw notFound();
  // A concurrent catalog deletion may finish after the initial lookup.
  if (!(await Badge.exists({ _id: badge._id, deleting: { $ne: true } }))) {
    await User.updateOne(recipient(req), revokeBadge(String(badge._id)));
    throw notFound();
  }
  res.sendStatus(204);
}

export async function remove(req: Request, res: Response) {
  const badgeId = id(req.params.id);
  // Mark first to prevent new grants. An interrupted deletion can resume with the same ID.
  await Badge.updateOne({ _id: badgeId }, { $set: { deleting: true } });
  await User.updateMany({ "badges.id": badgeId }, revokeBadge(badgeId));
  await Badge.deleteOne({ _id: badgeId, deleting: true });
  res.sendStatus(204);
}

function revokeBadge(badgeId: string) {
  return [{ $set: {
    badges: { $filter: { input: { $ifNull: ["$badges", []] }, cond: { $ne: ["$$this.id", badgeId] } } },
    hiddenBadgeIds: { $setDifference: [{ $ifNull: ["$hiddenBadgeIds", []] }, [badgeId]] },
    nicknameBadge: { $cond: [{ $eq: ["$nicknameBadge.id", badgeId] }, "$$REMOVE", "$nicknameBadge"] },
  } }];
}

export async function revoke(req: Request, res: Response) {
  const result = await User.updateOne(recipient(req), revokeBadge(id(req.params.id)));
  if (!result.matchedCount) throw notFound();
  res.sendStatus(204);
}
