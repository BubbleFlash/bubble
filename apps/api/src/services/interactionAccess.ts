import type { InteractionDenial } from "@commune/shared";
import { CommunityBan, UserBlock } from "../models/InteractionBlock.js";
import { AppError } from "../utils/errors.js";

export const pairScope = (a: unknown, b: unknown) => "pair:" + [String(a), String(b)].sort().join(":");
export const groupScope = (id: unknown) => "group:" + String(id);
export const groupUserScope = (id: unknown, user: unknown) => groupScope(id) + ":" + String(user);
export const blockId = (a: unknown, b: unknown) => String(a) + ":" + String(b);
export const activeBan = () => ({ $or: [{ until: null }, { until: { $gt: new Date() } }, { pendingRemoval: true }] });
export const personalDenial: InteractionDenial = { kind: "personalBlock" };
const banDenial = (ban: { reason?: string | null; until?: Date | null }): InteractionDenial => ({
  kind: "communityBan", reason: ban.reason ?? undefined, until: ban.until?.toISOString() ?? null,
});

export async function pairBlocks(a: string, b: unknown) {
  if (a === String(b)) return [];
  return UserBlock.find({ _id: { $in: [blockId(a, b), blockId(b, a)] } }).lean();
}
export async function communityDenial(user: string, community: unknown) {
  const ban = await CommunityBan.findOne({ _id: blockId(community, user), ...activeBan() }).lean();
  return ban ? banDenial(ban) : undefined;
}
export async function personalBlock(user: string, other: unknown) {
  return (await pairBlocks(user, other)).length ? personalDenial : undefined;
}
export function denyInteraction(denial: InteractionDenial | undefined) {
  if (denial) throw new AppError(403, "Interaction blocked", undefined, denial);
}
export async function requirePair(user: string, other: unknown) {
  denyInteraction(await personalBlock(user, other));
}
export async function requireCommunityInteraction(user: string, community: unknown) {
  denyInteraction(await communityDenial(user, community));
}
type Subject = { author: unknown; community?: unknown };
function idOf(subject: unknown) {
  return subject && typeof subject === "object" && "_id" in subject ? subject._id : subject;
}
export function postScope(post: Subject, user: string) {
  return post.community ? groupUserScope(idOf(post.community), user) : pairScope(user, idOf(post.author));
}
export async function postDenial(post: Subject, user: string) {
  return post.community ? communityDenial(user, idOf(post.community)) : personalBlock(user, idOf(post.author));
}
export async function permitPost(post: Subject, user: string) { denyInteraction(await postDenial(post, user)); }

/** Batch access for all visible rows, avoiding per-card lookups. */
export async function interactionMap(user: string | undefined, posts: Subject[]) {
  const result = new Map<string, InteractionDenial>();
  if (!user || !posts.length) return result;
  const groups = [...new Set(posts.filter(p => p.community).map(p => String(idOf(p.community))))];
  const authors = [...new Set(posts.filter(p => !p.community).map(p => String(idOf(p.author))).filter(id => id !== user))];
  const [blocks, bans] = await Promise.all([
    authors.length ? UserBlock.find({ _id: { $in: authors.flatMap(id => [blockId(user,id),blockId(id,user)]) } }).lean() : [],
    groups.length ? CommunityBan.find({ user, community: { $in: groups }, ...activeBan() }).lean() : [],
  ]);
  blocks.forEach(b => result.set(pairScope(b.blocker,b.blocked), personalDenial));
  bans.forEach(b => result.set(groupUserScope(b.community, user), banDenial(b)));
  return result;
}
