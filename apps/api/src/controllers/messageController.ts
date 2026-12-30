import { textPreview } from "../utils/textPreview.js";
import { accountRestriction } from "../services/restrictions.js";
import type { Request, Response } from "express";
import mongoose from "mongoose";
import type { AvatarFrame, ConversationDTO, ForwardedFromDTO, MessageDTO, MessagePage, PollDTO, PollVotersQuery, ReplyPreviewDTO, RepostSource, SendMessageInput } from "@commune/shared";
import { Conversation } from "../models/Conversation.js";
import { Message } from "../models/Message.js";
import { MessageImage } from "../models/MessageImage.js";
import { randomBytes } from "node:crypto";
import { detectImageType } from "../utils/images.js";
import { createDownloadUrl, uploadObject } from "../services/storageService.js";
import { cancelPollVote, closePoll, deletePollVotes, initialPoll, listPollVoters, newPoll, pollResult, pollScope, presentPolls, voteInPoll } from "../services/polls.js";
import { locked } from "../services/writeLocks.js";
import { pairScope, personalBlock, postScope, permitPost, requirePair } from "../services/interactionAccess.js";
import { loadPostMusic, validateMusicTrackIds } from "../services/postMusic.js";
import { presentReposts, validateRepostSource, type ValidatedRepostSource } from "../services/repostService.js";
import { notifyRepost } from "../services/notificationService.js";
import { User } from "../models/User.js";
import { badRequest, forbidden, notFound } from "../utils/errors.js";
import { pushConfigured, pushToUser } from "../services/pushService.js";
import { emitToUsers, onlineUsers } from "../services/realtime.js";
import { isPlusActive } from "../utils/plan.js";
import { findByUsername } from "./userController.js";
import { env } from "../config/env.js";
import { allowAccountAction } from "../middleware/rateLimit.js";

const PREVIEW_LENGTH = 120;
const USER_FIELDS = "username displayName bio avatarUrl avatarFrame nicknameBadge plusUntil banned accountRestriction deletionExpiresAt anonymizedAt";

interface LeanUser {
  _id: unknown;
  username: string;
  displayName?: string | null;
  bio?: string;
  avatarUrl?: string | null;
  nicknameBadge?: import("@commune/shared").ProfileBadge | null;
  avatarFrame?: AvatarFrame | null;
  plusUntil?: Date | null;
}
interface LeanConversation {
  _id: unknown;
  participants: unknown[];
  lastMessageAt: Date;
  unread?: Record<string, number> | null;
  mutedUntil?: Record<string, Date> | null;
}
interface LeanMessage {
  _id: unknown;
  conversation: unknown;
  sender: unknown;
  text: string;
  musicTrackIds?: unknown[];
  clientMessageId?: string;
  imageIds?: unknown[];
  poll?: import("../services/polls.js").StoredPoll;
  repost?: { post: mongoose.Types.ObjectId; comment?: mongoose.Types.ObjectId };
  replyTo?: mongoose.Types.ObjectId | unknown;
  forwardedFrom?: ForwardedFromDTO;
  createdAt: Date;
  editedAt?: Date;
}

const str = (v: unknown) => String(v);
const pairKey = (a: string, b: string) => [a, b].sort().join(":");
const newestFirst = { createdAt: -1, _id: -1 } as const;

function messageText(message: { text: string; imageIds?: unknown[]; repost?: unknown; poll?: { question: string } }) {
  return message.text || (message.poll ? `Опрос: ${message.poll.question}` : message.repost ? "Репост" : message.imageIds?.length ? "Фото" : "Музыка");
}

async function presentReplies(rows: LeanMessage[]) {
  const replyIds = Array.from(
    new Set(
      rows
        .map((row) => (row.replyTo ? str(row.replyTo) : ""))
        .filter((id): id is string => Boolean(id) && mongoose.isValidObjectId(id)),
    ),
  );
  const result = new Map<string, ReplyPreviewDTO>();
  if (!replyIds.length) return result;

  const originals = (await Message.find({ _id: { $in: replyIds } })
    .select("_id sender text imageIds musicTrackIds repost poll.question")
    .lean()) as unknown as Array<{
    _id: unknown;
    sender: unknown;
    text: string;
    imageIds?: unknown[];
    musicTrackIds?: unknown[];
    repost?: unknown;
    poll?: { question: string };
  }>;

  const byId = new Map(originals.map((orig) => [str(orig._id), orig]));
  const senderIds = Array.from(new Set(originals.map((orig) => str(orig.sender))));
  const users = (await User.find({ _id: { $in: senderIds } })
    .select("username displayName")
    .lean()) as unknown as Array<{ _id: unknown; username: string; displayName?: string | null }>;
  const senderNames = new Map(users.map((u) => [str(u._id), u.displayName || u.username]));

  for (const id of replyIds) {
    const orig = byId.get(id);
    if (!orig) {
      result.set(id, { id, unavailable: true });
      continue;
    }
    const senderId = str(orig.sender);
    result.set(id, {
      id,
      unavailable: false,
      senderId,
      senderName: senderNames.get(senderId) ?? "Пользователь",
      text: orig.text || (orig.poll ? `Опрос: ${orig.poll.question}` : ""),
      hasAttachments: Boolean(orig.imageIds?.length || orig.musicTrackIds?.length || orig.repost || orig.poll),
    });
  }

  return result;
}

function toMessageDTO(
  m: LeanMessage,
  musicAttachments: MessageDTO["musicAttachments"] = [],
  repost?: MessageDTO["repost"],
  replyTo?: MessageDTO["replyTo"],
  poll?: PollDTO,
): MessageDTO {
  return {
    id: str(m._id),
    conversationId: str(m.conversation),
    senderId: str(m.sender),
    text: m.text,
    musicAttachments,
    imageIds: (m.imageIds ?? []).map(str),
    ...(m.poll ? { poll: poll ?? initialPoll(m.poll) } : {}),
    ...(m.repost ? { hasRepost: true, repost } : {}),
    ...(replyTo ? { replyTo } : {}),
    ...(m.forwardedFrom ? { forwardedFrom: m.forwardedFrom } : {}),
    ...(m.clientMessageId ? { clientMessageId: m.clientMessageId } : {}),
    createdAt: m.createdAt.toISOString(),
    ...(m.editedAt ? { editedAt: m.editedAt.toISOString() } : {}),
  };
}

function toConversationDTO(c: LeanConversation, me: string, other: LeanUser, last?: Parameters<typeof messageText>[0] & Pick<LeanMessage, "sender" | "createdAt">): ConversationDTO {
  const counts = c.unread && typeof c.unread === "object" ? c.unread : {};
  const unread = Number(counts[me] ?? 0);
  const otherUnread = Number(counts[str(other._id)] ?? 0);
  return {
    id: str(c._id),
    mutedUntil: c.mutedUntil?.[me] ? c.mutedUntil[me].toISOString() : null,
    other: {
      id: str(other._id),
      username: other.username,
      displayName: other.displayName ?? undefined,
      bio: other.bio ?? "",
      avatarUrl: other.avatarUrl ?? null,
      nicknameBadge: other.nicknameBadge ?? undefined,
      avatarFrame: other.avatarFrame ?? undefined,
      plus: isPlusActive(other.plusUntil),
    },
    lastMessage: last
      ? {
        text: textPreview(messageText(last), PREVIEW_LENGTH),
        senderId: str(last.sender),
        createdAt: last.createdAt.toISOString(),
      }
      : null,
    lastMessageAt: (last?.createdAt ?? c.lastMessageAt).toISOString(),
    unread,
    unreadByOther: otherUnread,
    seenByOther:
      Boolean(last && str(last.sender) === me && otherUnread === 0),
  };
}

/** Loads a conversation and makes sure the caller is one of its two participants. */
async function loadConversation(id: string | undefined, me: string) {
  if (!id || !mongoose.isValidObjectId(id)) throw notFound("Conversation not found");
  const convo = (await Conversation.findById(id).lean()) as LeanConversation | null;
  // Same answer for "doesn't exist" and "not yours" so ids can't be probed.
  if (!convo || !convo.participants.some((p) => str(p) === me))
    throw notFound("Conversation not found");
  const otherId = convo.participants.map(str).find((p) => p !== me);
  return { convo, otherId: otherId ?? me };
}

/** Push notification for the recipient when they are not looking at the site. Never throws. */
async function notifyByPush(convoId: string, me: string, otherId: string, text: string) {
  if (!pushConfigured()) return;
  const convoDoc = await Conversation.findById(convoId).select("mutedUntil").lean();
  const mutedUntil = convoDoc?.mutedUntil?.[otherId];
  if (mutedUntil && new Date(mutedUntil) > new Date()) return;
  const sender = (await User.findById(me).select("username displayName").lean()) as {
    username?: string;
    displayName?: string;
  } | null;
  await pushToUser(otherId, "message", {
    title: sender?.displayName || sender?.username || "Someone",
    body: text,
    url: `/messages/${convoId}`,
    tag: `msg-${convoId}`,
  });
}

async function saveMessage(convoId: string, me: string, otherId: string, input: SendMessageInput, poll: ReturnType<typeof newPoll>, source?: ValidatedRepostSource, recipientMutedUntil?: Date | null) {
  const { text, musicTrackIds = [], clientMessageId, imageIds = [], repost, replyToId, forwardedFrom } = input;
  let validReplyToId: mongoose.Types.ObjectId | undefined;
  if (replyToId) {
    const targetReply = await Message.findOne({ _id: replyToId, conversation: convoId }).select("_id").lean();
    if (!targetReply) throw badRequest("Reply target not found in this conversation");
    validReplyToId = targetReply._id as mongoose.Types.ObjectId;
  }

  const post = source?.post;
  const repostAncestors = post ? [...(post.repostAncestors ?? []), post._id] : undefined;
  const message = await Message.create({
    conversation: convoId,
    sender: me,
    text,
    musicTrackIds,
    clientMessageId,
    imageIds,
    repost,
    repostAncestors,
    poll,
    ...(validReplyToId ? { replyTo: validReplyToId } : {}),
    ...(forwardedFrom ? { forwardedFrom } : {}),
  });
  const summary = messageText({ text, repost, imageIds, poll });
  await Conversation.updateOne(
    { _id: convoId },
    {
      $max: { lastMessageAt: message.createdAt },
      $inc: { [`unread.${otherId}`]: 1 },
    },
  );
  const row = message.toObject() as unknown as LeanMessage;
  const [music, replyMap, [repostPreview]] = await Promise.all([
    loadPostMusic([row]),
    presentReplies([row]),
    presentReposts([row.repost], me),
  ]);
  const replyTo = row.replyTo ? replyMap.get(str(row.replyTo)) : undefined;
  // Live events carry no repost preview. Each participant fetches their own accessible version.
  const dto = toMessageDTO(row, music.get(str(row._id)) ?? [], undefined, replyTo);
  const senderDto = row.poll ? { ...dto, poll: await pollResult("message", row, me) } : dto;
  // Poll results and mute preferences are projected separately for the author and recipient.
  const muted = Boolean(recipientMutedUntil && new Date(recipientMutedUntil) > new Date());
  const delivery = row.poll || muted ? Promise.all([
    emitToUsers([me], "message:new", { message: senderDto }),
    emitToUsers([otherId], "message:new", { message: dto, ...(muted ? { muted: true } : {}) }),
  ]) : emitToUsers([me, otherId], "message:new", { message: dto });
  // Muted conversations still receive live events; only push delivery is suppressed.
  await Promise.all([
    delivery,
    muted ? undefined : notifyByPush(convoId, me, otherId, summary),
    source && notifyRepost(source, me),
  ]);
  return { ...senderDto, ...(repostPreview ? { repost: repostPreview } : {}) };
}

/** GET /messages: your conversations, most recent first. */
export async function listConversations(req: Request, res: Response) {
  const me = req.userId!;
  const convos = await Conversation.aggregate<LeanConversation & { last: LeanMessage[] }>([
    { $match: { participants: new mongoose.Types.ObjectId(me) } },
    { $sort: { lastMessageAt: -1 } },
    { $limit: 50 },
    { $lookup: {
      from: Message.collection.name,
      localField: "_id",
      foreignField: "conversation",
      pipeline: [
        { $sort: newestFirst },
        { $limit: 1 },
        { $project: { text: 1, imageIds: 1, repost: 1, "poll.question": 1, sender: 1, createdAt: 1 } },
      ],
      as: "last",
    } },
  ]);

  const otherIds = convos.map((c) => c.participants.map(str).find((p) => p !== me) ?? me);
  const users = (await User.find({ _id: { $in: otherIds } })
    .select(USER_FIELDS)
    .lean()) as unknown as (LeanUser & Parameters<typeof accountRestriction>[0])[];
  const byId = new Map(users.map((u) => [str(u._id), u]));
  const online = await onlineUsers(otherIds);
  const out: ConversationDTO[] = [];
  convos.forEach((c, i) => {
    const other = byId.get(otherIds[i]!);
    if (other && !accountRestriction(other)) {
      const conversation = toConversationDTO(c, me, other, c.last[0]);
      conversation.other.online = online.has(str(other._id));
      out.push(conversation);
    }
  });
  out.sort((a, b) => Date.parse(b.lastMessageAt) - Date.parse(a.lastMessageAt));
  res.json(out);
}

/** GET /messages/unread-count: how many conversations have unread messages. */
export async function unreadCount(req: Request, res: Response) {
  const me = req.userId!;
  const count = await Conversation.countDocuments({
    participants: me,
    [`unread.${me}`]: { $gt: 0 },
  });
  res.json({ count });
}

async function markConversationRead(convo: LeanConversation, me: string, otherId: string) {
  const unread = convo.unread?.[me] ?? 0;
  if (!unread) return;
  const conversationId = str(convo._id);
  const counter = `unread.${me}`;
  const result = await Conversation.updateOne(
    { _id: conversationId, [counter]: unread, lastMessageAt: convo.lastMessageAt },
    { $set: { [counter]: 0 } },
  );
  if (result.modifiedCount) {
    const blocked = await personalBlock(me, otherId);
    await emitToUsers(blocked ? [me] : [otherId, me], "message:read", { conversationId, readerId: me });
  }
}

/** GET /messages/:id: a page of messages (newest page first request; older via cursor). */
export async function getMessages(req: Request, res: Response) {
  const me = req.userId!;
  const { convo, otherId } = await loadConversation(req.params.id, me);
  const { cursor, limit } = res.locals.query as { cursor?: string; limit: number };
  const [timestamp, cursorId] = cursor?.split("~") ?? [];
  const oldest = timestamp ? new Date(timestamp) : undefined;
  const before = cursorId
    ? { $or: [{ createdAt: { $lt: oldest } }, { createdAt: oldest, _id: { $lt: cursorId } }] }
    : oldest ? { createdAt: { $lt: oldest } } : {};

  const rows = (await Message.find({
    conversation: str(convo._id),
    ...before,
  })
    .sort(newestFirst)
    .limit(limit + 1)
    .lean()) as unknown as LeanMessage[];

  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit); // newest first
  const last = page.at(-1);
  const nextCursor = hasMore && last ? `${last.createdAt.toISOString()}~${str(last._id)}` : null;

  // Opening the latest page counts as reading the conversation.
  if (!cursor) await markConversationRead(convo, me, otherId);

  const other = (await User.findById(otherId)
    .select(USER_FIELDS)
    .lean()) as unknown as LeanUser | null;
  page.reverse(); // oldest first for display
  const denial = await personalBlock(me, otherId);
  const [music, reposts, polls, replies] = await Promise.all([
    loadPostMusic(page),
    presentReposts(page.map((row) => row.repost), me),
    presentPolls("message", page, me),
    presentReplies(page),
  ]);
  if (denial) for (const poll of polls.values()) { poll.canVote = false; poll.canClose = false; }
  const result: MessagePage & { conversation?: ConversationDTO } = {
    items: page.map((row, index) => toMessageDTO(row, music.get(str(row._id)) ?? [], reposts[index], replies.get(str(row.replyTo)), polls.get(str(row._id)))),
    nextCursor,
  };
  if (!cursor && other) {
    result.conversation = toConversationDTO(convo, me, other, page.at(-1));
    result.conversation.interactionDenied = denial;
    result.conversation.other.online = (await onlineUsers([otherId])).has(otherId);
  }
  res.json(result);
}

async function ownMessage(req: Request) {
  const me = req.userId!;
  const { convo, otherId } = await loadConversation(req.params.id, me);
  const id = req.params.messageId;
  if (!mongoose.isObjectIdOrHexString(id)) throw notFound("Message not found");
  const filter = { _id: id, conversation: convo._id, sender: me };
  const message = await Message.findOne(filter).lean();
  if (!message) throw notFound("Message not found");
  return { convo, otherId, filter, message };
}

async function clearLegacyPreview(convo: LeanConversation, message: Pick<LeanMessage, "createdAt" | "sender">) {
  await Conversation.updateOne(
    { _id: convo._id, lastMessageAt: message.createdAt, lastMessageSender: message.sender },
    { $unset: { lastMessageText: "", lastMessageSender: "" } },
  );
}

export async function editMessage(req: Request, res: Response) {
  const { convo, otherId, filter, message } = await ownMessage(req);
  await locked([pairScope(req.userId!, otherId)], async () => {
    await requirePair(req.userId!, otherId);
    const { text } = req.body as { text: string };
    if (!text && !message.imageIds?.length && !message.musicTrackIds?.length && !message.repost && !message.poll) {
      throw badRequest("Write a message or attach a file");
    }
    if (text !== message.text) {
      const result = await Message.updateOne(filter, { $set: { text, editedAt: new Date() } });
      if (!result.matchedCount) throw notFound("Message not found");
      await clearLegacyPreview(convo, message);
      await emitToUsers([req.userId!, otherId], "message:changed", { conversationId: str(convo._id) });
    }
    res.status(204).end();
  });
}

export async function votePoll(req: Request, res: Response) {
  const me = req.userId!;
  const { convo, otherId } = await loadConversation(req.params.id, me);
  const id = req.params.messageId;
  if (!mongoose.isObjectIdOrHexString(id)) throw notFound("Message not found");
  const filter = { _id: id, conversation: convo._id, "poll.question": { $exists: true } };
  await locked([pairScope(me, otherId), pollScope("message", id)], async () => {
    await requirePair(me, otherId);
    const message = await Message.findOne(filter).lean();
    if (!message?.poll) throw notFound("Poll not found");
    const poll = req.method === "DELETE" ? await cancelPollVote("message", message, me)
      : req.method === "PATCH" ? await closePoll("message", message, me)
      : await voteInPoll("message", message, me, req.body.options ?? [req.body.option]);
    if (!await Message.exists(filter)) {
      await deletePollVotes("message", message._id);
      throw notFound("Poll not found");
    }
    await emitToUsers([me, otherId], "message:changed", { conversationId: str(convo._id) });
    res.json(poll);
  });
}

export async function pollVoters(req: Request, res: Response) {
  const { convo } = await loadConversation(req.params.id, req.userId!);
  const id = req.params.messageId;
  if (!mongoose.isObjectIdOrHexString(id)) throw notFound("Message not found");
  const message = await Message.findOne({ _id: id, conversation: convo._id }).lean();
  if (!message) throw notFound("Message not found");
  res.json(await listPollVoters("message", message, req.userId!, res.locals.query as PollVotersQuery));
}

export async function deleteMessage(req: Request, res: Response) {
  const { convo, otherId, filter, message } = await ownMessage(req);
  await locked([pairScope(req.userId!, otherId), pollScope("message", message._id)], async () => {
    await requirePair(req.userId!, otherId);
    const deleted = await Message.deleteOne(filter);
    if (deleted.deletedCount) {
      const counter = `unread.${otherId}`;
      const unread = convo.unread?.[otherId] ?? 0;
      const newerFromSender = unread ? await Message.countDocuments({
        conversation: convo._id,
        sender: req.userId!,
        $or: [{ createdAt: { $gt: message.createdAt } }, { createdAt: message.createdAt, _id: { $gt: message._id } }],
      }) : 0;
      await Promise.all([
        message.poll && deletePollVotes("message", message._id),
        clearLegacyPreview(convo, message),
        unread > newerFromSender && Conversation.updateOne(
          { _id: convo._id, [counter]: unread, lastMessageAt: convo.lastMessageAt },
          { $inc: { [counter]: -1 } },
        ),
      ]);
      await emitToUsers([req.userId!, otherId], "message:changed", { conversationId: str(convo._id) });
    }
    res.status(204).end();
  });
}

/** POST /messages/:id: reply in an existing conversation. */
export async function send(req: Request, res: Response) {
  const me = req.userId!;
  const { convo, otherId } = await loadConversation(req.params.id, me);
  const input = req.body as SendMessageInput;
  const source = await validateMessageAttachments(me, input);
  await locked([pairScope(me, otherId), ...(source ? [postScope(source.post, me)] : [])], async () => {
    await requirePair(me, otherId);
    if (source) await permitPost(source.post, me);
    const other = await User.findById(otherId).select("banned accountRestriction deletionExpiresAt anonymizedAt").lean();
    if (!other || other.deletionExpiresAt || other.anonymizedAt || accountRestriction(other)) throw forbidden("You can't message this account");
    res.status(201).json(await saveMessage(str(convo._id), me, otherId, input, newPoll(input.poll), source, convo.mutedUntil?.[otherId]));
  });
}

/** POST /messages/with/:username: send to a person, creating the conversation if needed. */
export async function start(req: Request, res: Response) {
  const me = req.userId!;
  const target = await findByUsername(req.params.username);
  const targetId = str(target._id);
  if (targetId === me) throw badRequest("You can't message yourself");
  if (accountRestriction(target)) throw forbidden("You can't message this account");
  const input = req.body as SendMessageInput;
  const source = await validateMessageAttachments(me, input);
  await locked([pairScope(me, targetId), ...(source ? [postScope(source.post, me)] : [])], async () => {
    await requirePair(me, targetId);
    if (source) await permitPost(source.post, me);
    const key = pairKey(me, targetId);
    if (env.NODE_ENV !== "test" && !await Conversation.exists({ key }) && !await allowAccountAction(req, res, "chat-create", targetId)) return;
    const poll = newPoll(input.poll);
    const convo = (await Conversation.findOneAndUpdate(
      { key },
      { $setOnInsert: { key, participants: [me, targetId], lastMessageAt: new Date() } },
      { upsert: true, new: true },
    ).lean()) as unknown as LeanConversation;

    const message = await saveMessage(str(convo._id), me, targetId, input, poll, source, convo.mutedUntil?.[targetId]);
    res.status(201).json({ conversationId: str(convo._id), message });
  });
}

async function validateMessageAttachments(userId: string, { musicTrackIds = [], imageIds = [], repost, forwardMessageId }: {
  forwardMessageId?: string;
  musicTrackIds?: string[];
  imageIds?: string[];
  repost?: RepostSource;
}) {
  const [, , source] = await Promise.all([
    validateMusicTrackIds(musicTrackIds),
    validateImages(userId, imageIds, forwardMessageId),
    repost ? validateRepostSource(repost, userId) : undefined,
  ]);
  return source;
}

async function validateImages(userId: string, ids: string[], forwardMessageId?: string) {
  if (!ids.length) return;
  if (forwardMessageId) {
    // Match the complete ordered attachment list in a message visible to this participant.
    const original = await Message.findOne({ _id: forwardMessageId, imageIds: ids }).select("conversation").lean();
    if (!original || !await Conversation.exists({ _id: original.conversation, participants: userId })) {
      throw badRequest("Invalid message images");
    }
  }
  const filter = forwardMessageId ? {} : { owner: userId };
  if (await MessageImage.countDocuments({ _id: { $in: ids }, ...filter }) !== ids.length) throw badRequest("Invalid message images");
}

export async function uploadImage(req: Request, res: Response) {
  const file = req.file;
  if (!file) throw badRequest("No file uploaded");
  const ext = detectImageType(file.buffer);
  if (!ext) throw badRequest("Only PNG, JPEG, GIF and WebP images are allowed");
  const types: Record<string, string> = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
  const storageKey = `message-images/${randomBytes(16).toString("hex")}.${ext}`;
  await uploadObject(storageKey, file.buffer, types[ext]!);
  const image = await MessageImage.create({ owner: req.userId!, storageKey });
  res.status(201).json({ url: image.id });
}

export async function imageUrl(req: Request, res: Response) {
  const id = req.params.imageId;
  if (!id || !mongoose.isValidObjectId(id)) throw notFound("Image not found");
  const image = await MessageImage.findById(id).lean();
  if (!image) throw notFound("Image not found");
  if (str(image.owner) !== req.userId) {
    const messages = await Message.find({ imageIds: image._id }).select("conversation").lean();
    const accessible = await Conversation.exists({ _id: { $in: messages.map((item) => item.conversation) }, participants: req.userId });
    if (!accessible) throw notFound("Image not found");
  }
  res.set("Cache-Control", "private, no-store");
  res.json({ url: await createDownloadUrl(image.storageKey, 120) });
}

/** POST /messages/:id/read: the person is looking at the conversation, so mark it read. */
export async function markRead(req: Request, res: Response) {
  const me = req.userId!;
  const { convo, otherId } = await loadConversation(req.params.id, me);
  await markConversationRead(convo, me, otherId);
  res.status(204).end();
}
export async function setMute(req: Request, res: Response) {
  const me = req.userId!;
  const { convo } = await loadConversation(req.params.id, me);

  // Получаем время, до которого нужно отключить (если null - значит включить обратно)
  const { mutedUntil } = req.body as { mutedUntil: string | null };

  // Обновляем поле в базе данных для текущего пользователя
  await Conversation.updateOne(
    { _id: convo._id },
    { $set: { [`mutedUntil.${me}`]: mutedUntil ? new Date(mutedUntil) : null } }
  );
  await emitToUsers([me], "message:changed", { conversationId: str(convo._id) });

  res.status(204).end();
}
