import { Types } from "mongoose";
import { DEFAULT_POLL_RESULTS_VISIBILITY, type PollDTO, type PollInput, type PollVoterDTO, type PollVotersQuery } from "@commune/shared";
import { PollVote } from "../models/PollVote.js";
import { User } from "../models/User.js";
import { Post } from "../models/Post.js";
import { Message } from "../models/Message.js";
import { badRequest, conflict, forbidden, notFound } from "../utils/errors.js";

export type PollKind = "post" | "message";
export type StoredPoll = { question: string; options: string[]; multiple?: boolean | null; anonymous?: boolean | null; allowRevote?: boolean | null; durationMinutes?: number | null; resultsVisibility?: PollInput["resultsVisibility"] | null; closesAt?: Date | null; closedAt?: Date | null };
type PollRow = { _id: unknown; poll?: StoredPoll | null; author?: unknown; sender?: unknown };
const creator = (row: PollRow) => {
  const author = row.sender ?? row.author;
  return String(author && typeof author === "object" && "_id" in author ? author._id : author);
};
export const pollScope = (kind: PollKind, id: unknown) => `poll:${kind}:${id}`;

export function newPoll(input?: PollInput): StoredPoll | undefined {
  if (!input) return undefined;
  const now = Date.now();
  const closesAt = input.closesAt ? new Date(input.closesAt) : input.durationMinutes ? new Date(now + input.durationMinutes * 60_000) : undefined;
  if (closesAt && !(closesAt.getTime() > now)) throw badRequest("Дата и время завершения опроса должны быть в будущем");
  return { ...input, resultsVisibility: input.resultsVisibility ?? DEFAULT_POLL_RESULTS_VISIBILITY, closesAt };
}
function isClosed(poll: StoredPoll) { return Boolean(poll.closedAt || (poll.closesAt && poll.closesAt.getTime() <= Date.now())); }
function reveal(poll: PollDTO, owner: boolean) {
  return owner || poll.resultsVisibility === "always" || poll.closed || (poll.resultsVisibility === "afterVote" && Boolean(poll.myVotes?.length));
}
export function emptyPoll(poll: StoredPoll, userId?: string, owner?: boolean): PollDTO {
  const dto: PollDTO = {
    question: poll.question,
    options: poll.options.map((text) => ({ text, votes: 0, percent: 0 })),
    totalVotes: 0, myVote: null, myVotes: [],
    multiple: poll.multiple ?? false,
    anonymous: poll.anonymous ?? true,
    allowRevote: poll.allowRevote ?? true,
    resultsVisibility: poll.resultsVisibility ?? "always",
    closed: isClosed(poll),
    closesAt: poll.closesAt?.toISOString(),
    canClose: Boolean(owner && !isClosed(poll)),
    canVote: Boolean(userId && !isClosed(poll)),
  };
  return dto;
}
function finish(dto: PollDTO, owner = false) {
  dto.resultsVisible = Boolean(reveal(dto, owner));
  dto.canViewVoters = !dto.anonymous && dto.resultsVisible;
  if (!dto.resultsVisible) {
    delete dto.totalVotes;
    dto.options = dto.options.map(({ text }) => ({ text }));
  } else {
    for (const option of dto.options) option.percent = dto.totalVotes ? Math.round((option.votes ?? 0) / dto.totalVotes * 1000) / 10 : 0;
  }
  return dto;
}
const selection = (vote: { options?: number[] | null; option?: number | null }): number[] => vote.options?.length ? vote.options : typeof vote.option === "number" ? [vote.option] : [];
const selectedExpression = { $cond: [{ $gt: [{ $size: { $ifNull: ["$options", []] } }, 0] }, "$options", ["$option"]] };
export async function presentPolls(kind: PollKind, rows: PollRow[], userId?: string) {
  const polls = new Map<string, PollDTO>();
  for (const row of rows) if (row.poll) polls.set(String(row._id), emptyPoll(row.poll, userId, Boolean(userId && creator(row) === userId)));
  if (!polls.size) return polls;
  const [results] = await PollVote.aggregate<{
    totals: { _id: Types.ObjectId; count: number }[];
    options: { _id: { target: Types.ObjectId; option: number }; count: number }[];
    mine: { target: Types.ObjectId; choices: number[] }[];
  }>([
    { $match: { kind, target: { $in: [...polls.keys()].map(id => new Types.ObjectId(id)) } } },
    { $project: { target: 1, user: 1, choices: selectedExpression } },
    { $facet: {
      totals: [{ $group: { _id: "$target", count: { $sum: 1 } } }],
      options: [{ $unwind: "$choices" }, { $group: { _id: { target: "$target", option: "$choices" }, count: { $sum: 1 } } }],
      mine: userId ? [{ $match: { user: new Types.ObjectId(userId) } }, { $project: { target: 1, choices: 1 } }] : [{ $match: { user: null } }],
    } },
  ]);
  if (results) {
    for (const { _id, count } of results.totals) { const poll = polls.get(String(_id)); if (poll) poll.totalVotes = count; }
    for (const { _id, count } of results.options) { const option = polls.get(String(_id.target))?.options[_id.option]; if (option) option.votes = count; }
    for (const { target, choices } of results.mine) {
      const poll = polls.get(String(target));
      if (poll) { poll.myVotes = choices; poll.myVote = choices[0] ?? null; }
    }
  }
  for (const row of rows) {
    const poll = polls.get(String(row._id));
    if (poll) finish(poll, Boolean(userId && creator(row) === userId));
  }
  return polls;
}
export async function pollResult(kind: PollKind, row: PollRow, userId: string) {
  if (!row.poll) throw notFound("Poll not found");
  return (await presentPolls(kind, [row], userId)).get(String(row._id))!;
}
export async function voteInPoll(kind: PollKind, row: PollRow, userId: string, choices: number[]) {
  const poll = row.poll;
  if (!poll) throw notFound("Poll not found");
  if (isClosed(poll)) throw conflict("Опрос завершён");
  const options = [...new Set(choices)].sort((a,b) => a-b);
  if (!options.length || (!poll.multiple && options.length !== 1) || options.some(option => !Number.isInteger(option) || option < 0 || option >= poll.options.length)) throw badRequest("Invalid poll option");
  const target = String(row._id);
  const _id = `${kind}:${target}:${userId}`;
  const existing = await PollVote.findById(_id).lean();
  if (existing) {
    if (JSON.stringify(selection(existing).sort((a,b)=>a-b)) !== JSON.stringify(options)) throw conflict("Сначала отмените предыдущий голос");
    return pollResult(kind, row, userId);
  }
  if (isClosed(poll)) throw conflict("Опрос завершён");
  try {
    await PollVote.create({ _id, kind, target, user: userId, options, ...(options.length === 1 ? { option: options[0] } : {}) });
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    const saved = await PollVote.findById(_id).lean();
    if (!saved || JSON.stringify(selection(saved).sort((a,b)=>a-b)) !== JSON.stringify(options)) throw conflict("Сначала отмените предыдущий голос");
  }
  return pollResult(kind, row, userId);
}
export async function cancelPollVote(kind: PollKind, row: PollRow, userId: string) {
  if (!row.poll) throw notFound("Poll not found");
  if (isClosed(row.poll) || row.poll.allowRevote === false) throw forbidden("Отмена голоса недоступна");
  await PollVote.deleteOne({ _id: `${kind}:${row._id}:${userId}` });
  return pollResult(kind, row, userId);
}
export async function closePoll(kind: PollKind, row: PollRow, userId: string) {
  if (!row.poll) throw notFound("Poll not found");
  if (creator(row) !== userId) throw forbidden("Только автор может завершить опрос");
  if (!isClosed(row.poll)) {
    const closedAt = new Date();
    const update = { $set: { "poll.closedAt": closedAt } };
    const filter = { _id: row._id, "poll.question": { $exists: true }, "poll.closedAt": null };
    const result = kind === "post" ? await Post.updateOne(filter, update) : await Message.updateOne(filter, update);
    if (!result.matchedCount) throw conflict("Опрос изменился");
    row.poll.closedAt = closedAt;
  }
  return pollResult(kind, row, userId);
}
export async function listPollVoters(kind: PollKind, row: PollRow, userId: string, { after, option }: PollVotersQuery) {
  const poll = await pollResult(kind, row, userId);
  if (!poll.canViewVoters) throw forbidden("Список голосовавших недоступен");
  if (option !== undefined && option >= poll.options.length) throw badRequest("Invalid poll option");
  const choiceFilter = option === undefined ? {} : {
    $or: [{ options: option }, { option, $or: [{ options: null }, { options: { $size: 0 } }] }],
  };
  const votes = await PollVote.find({ kind, target: row._id, ...choiceFilter, ...(after ? { _id: { $gt: after } } : {}) }).sort({ _id: 1 }).limit(51).lean();
  const page = votes.slice(0, 50);
  const users = await User.find({ _id: { $in: page.map(v => v.user) } }).select("username displayName avatarUrl avatarFrame").lean();
  const byId = new Map(users.map(u => [String(u._id), u]));
  const items: PollVoterDTO[] = page.flatMap(v => {
    const u = byId.get(String(v.user));
    return u ? [{ id: String(u._id), username: u.username, displayName: u.displayName ?? undefined, avatarUrl: u.avatarUrl ?? null, avatarFrame: u.avatarFrame ?? undefined, options: selection(v) }] : [];
  });
  return { items, nextCursor: votes.length > 50 ? page.at(-1)!._id : null };
}
export function initialPoll(poll: StoredPoll): PollDTO { return finish(emptyPoll(poll)); }
export async function deletePollVotes(kind: PollKind, target: unknown) { await PollVote.deleteMany({ kind, target }); }
