import type { Request, Response } from "express";
import { avatarFrameImageId } from "@commune/shared";
import { FrameReport } from "../models/FrameReport.js";
import { User } from "../models/User.js";
import { Post } from "../models/Post.js";
import { Report } from "../models/Report.js";
import { Comment } from "../models/Comment.js";
import { CommentReport, commentReportTarget } from "../models/CommentReport.js";
import { visibleContent } from "../models/moderationFields.js";
import { loadReadablePostAuthor } from "../services/postAccess.js";
import { badRequest, conflict, notFound } from "../utils/errors.js";
import { idParam } from "../utils/params.js";

export async function createFrameReport(req: Request, res: Response) {
  const imageId = avatarFrameImageId.safeParse(req.params.id).data;
  if (!imageId) throw badRequest("Неверная рамка.");
  const author = await User.findOne({ "avatarFrame.imageId": imageId, deletionExpiresAt: null, anonymizedAt: null }).select("_id").lean();
  if (!author) throw notFound("Рамка уже снята.");
  if (String(author._id) === req.userId) throw badRequest("Нельзя пожаловаться на свою рамку.");
  try {
    await FrameReport.create({ imageId, author: author._id, reporter: req.userId, reason: req.body.reason, details: req.body.details });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw conflict("Вы уже пожаловались на эту рамку.");
    throw error;
  }
  res.status(201).json({ ok: true });
}

export async function createReport(req: Request, res: Response) {
  const id = idParam(req, "id");
  const author = await loadReadablePostAuthor(id, req.userId!);
  if (String(author) === req.userId) throw badRequest("You can't report your own post");

  try {
    await Report.create({
      snapshot: { content: (await Post.findById(id).select("content").lean())?.content, author },
      reporter: req.userId,
      post: id,
      reason: req.body.reason,
      details: req.body.details ?? "",
    });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      throw conflict("You already reported this post");
    }
    throw err;
  }
  res.status(201).json({ ok: true });
}

export async function createCommentReport(req: Request, res: Response) {
  const post = idParam(req, "id");
  const commentId = idParam(req, "commentId");
  await loadReadablePostAuthor(post, req.userId!);
  const comment = await Comment.findOne({ _id: commentId, post, ...visibleContent }).select("author content post").lean();
  if (!comment) throw notFound("Comment not found");
  if (String(comment.author) === req.userId) throw badRequest("You can't report your own comment");
  if (await CommentReport.exists({ reporter: req.userId, ...commentReportTarget(commentId) })) {
    throw conflict("You already reported this comment");
  }
  try {
    await CommentReport.create({
      reporter: req.userId,
      post: commentId,
      comment: commentId,
      reason: req.body.reason,
      details: req.body.details ?? "",
      snapshot: { content: comment.content, author: comment.author, parent: comment.post },
    });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) throw conflict("You already reported this comment");
    throw err;
  }
  res.status(201).json({ ok: true });
}
