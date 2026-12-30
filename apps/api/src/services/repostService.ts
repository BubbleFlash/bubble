import { Types } from "mongoose";
import type { RepostPreviewDTO, RepostSource } from "@commune/shared";
import { visibleContent } from "../models/moderationFields.js";
import { resolveCommentMentions } from "./commentMentions.js";
import { Comment } from "../models/Comment.js";
import { Post } from "../models/Post.js";
import { Message } from "../models/Message.js";
import { notFound } from "../utils/errors.js";
import { toAuthor, type PopulatedComment, type PopulatedPost } from "../utils/serializers.js";
import { AUTHOR_FIELDS, COMMUNITY_FIELDS, loadPost, readablePostFilter } from "./postAccess.js";
import { interactionMap, permitPost, postScope } from "./interactionAccess.js";
import { presentPolls } from "./polls.js";
import { loadPostMusic } from "./postMusic.js";
import { attachmentUrls, dimensionsFor, loadImageDimensions } from "./imageDimensions.js";
import { User } from "../models/User.js";
import { Membership } from "../models/Membership.js";
import { communityRole, meetsCommunityRole } from "./communityAccess.js";

type Source = NonNullable<PopulatedPost["repost"]>;
const PREVIEW_DEPTH = 3;

export interface ValidatedRepostSource {
  post: PopulatedPost;
  comment?: { _id: Types.ObjectId; author: Types.ObjectId };
}

export async function validateRepostSource(source: RepostSource, userId: string): Promise<ValidatedRepostSource> {
  const post = await loadPost(source.post, userId);
  await permitPost(post, userId);
  if (!source.comment) return { post };
  const comment = await Comment.findOne({ _id: source.comment, post: post._id, ...visibleContent }).select("author").lean();
  if (!comment) throw notFound("Comment not found");
  return { post, comment };
}

/** Resolve references afresh for each viewer, querying one level of the page's previews at a time. */
export async function presentReposts(
  sources: (Source | undefined)[],
  userId?: string,
  depth = PREVIEW_DEPTH,
): Promise<(RepostPreviewDTO | undefined)[]> {
  const refs = sources.filter((source): source is Source => Boolean(source));
  if (!refs.length) return sources.map(() => undefined);
  const filter = { _id: { $in: refs.map((source) => source.post) }, ...await readablePostFilter(userId) };
  if (depth === 0) {
    const visible = await Post.distinct("_id", filter);
    const allowed = new Set(visible.map(String));
    return sources.map((source) => source && (
      allowed.has(String(source.post)) ? { kind: "link", postId: String(source.post) } : { kind: "unavailable" }
    ));
  }

  const [posts, comments] = await Promise.all([
    Post.find(filter).populate("author", AUTHOR_FIELDS).populate("community", COMMUNITY_FIELDS).lean() as unknown as Promise<PopulatedPost[]>,
    refs.some((source) => source.comment)
      ? Comment.find({ ...visibleContent, _id: { $in: refs.flatMap((source) => source.comment ? [source.comment] : []) } })
          .populate("author", AUTHOR_FIELDS).lean() as unknown as Promise<PopulatedComment[]>
      : [],
  ]);
  const postsById = new Map(posts.filter((post) => post.author).map((post) => [String(post._id), post]));
  const commentsById = new Map(comments.filter((comment) => comment.author).map((comment) => [String(comment._id), comment]));
  const selectedPosts = new Set<PopulatedPost>();
  const selectedComments = new Set<PopulatedComment>();
  for (const source of refs) {
    const postId = String(source.post);
    const post = postsById.get(postId);
    if (!post) continue;
    if (!source.comment) {
      selectedPosts.add(post);
      continue;
    }
    const comment = commentsById.get(String(source.comment));
    if (comment && String(comment.post) === postId) selectedComments.add(comment);
  }
  const originals = [...selectedPosts];
  const quotes = [...selectedComments];
  const nestedPosts = originals.filter((post) => post.repost);
  const [music, nested, dimensions, polls, denials] = await Promise.all([
    loadPostMusic([
      ...originals.map(({ _id, musicTrackIds }) => ({ _id: `post:${_id}`, musicTrackIds })),
      ...quotes.map(({ _id, musicTrackIds }) => ({ _id: `comment:${_id}`, musicTrackIds })),
    ]),
    presentReposts(nestedPosts.map((post) => post.repost), userId, depth - 1),
    loadImageDimensions([...originals, ...quotes]),
    presentPolls("post", originals, userId),
    interactionMap(userId, originals),
    resolveCommentMentions(quotes),
  ]);
  const nestedById = new Map(nestedPosts.map((post, index) => [String(post._id), nested[index]]));
  const hidden = originals.filter((post) => post.hideAuthor && post.community);
  const [viewer, memberships] = userId && hidden.length ? await Promise.all([
    User.findById(userId).select("role").lean(),
    Membership.find({ user: userId, community: { $in: hidden.map((post) => post.community!._id) } }).select("community").lean(),
  ]) : [null, []];
  const membershipIds = new Map(memberships.map((row) => [String(row.community), row._id]));

  return sources.map((source): RepostPreviewDTO | undefined => {
    if (!source) return;
    const postId = String(source.post);
    const post = postsById.get(postId);
    if (!post) return { kind: "unavailable" };
    if (source.comment) {
      const comment = commentsById.get(String(source.comment));
      if (!comment || String(comment.post) !== postId) return { kind: "unavailable" };
      const commentId = String(comment._id);
      return {
        kind: "comment",
        postId,
        commentId,
        author: toAuthor(comment.author),
        content: comment.content,
        createdAt: comment.createdAt.toISOString(),
        adult: Boolean(post.adult),
        imageUrls: attachmentUrls(comment),
        imageDimensions: dimensionsFor(comment, dimensions),
        musicAttachments: music.get(`comment:${commentId}`) ?? [],
      };
    }
    const denial = userId ? denials.get(postScope(post, userId)) : undefined;
    const poll = polls.get(postId);
    if (poll && denial) { poll.canVote = false; poll.canClose = false; }
    return {
      kind: "post",
      hideAuthor: Boolean(post.hideAuthor && post.community),
      adult: Boolean(post.adult),
      postId,
      author: post.hideAuthor && post.community && String(post.author._id) !== userId && viewer?.role !== "admin" && viewer?.role !== "moderator" && !meetsCommunityRole(userId ? communityRole(post.community, userId, membershipIds.get(String(post.community._id))) : null, "editor")
        ? { id: "", username: "", displayName: "Автор скрыт", avatarUrl: null, plus: false } : toAuthor(post.author),
      content: post.content,
      createdAt: post.createdAt.toISOString(),
      imageUrls: attachmentUrls(post),
      imageDimensions: dimensionsFor(post, dimensions),
      musicAttachments: music.get(`post:${postId}`) ?? [],
      ...(poll ? { poll } : {}),
      ...(denial ? { interactionDenied: denial } : {}),
      community: post.community ? { slug: post.community.slug, name: post.community.name, avatarUrl: post.community.avatarUrl } : undefined,
      repost: nestedById.get(postId),
    };
  });
}

export async function repostCounts(ids: Types.ObjectId[]) {
  if (!ids.length) return new Map<string, number>();
  const rows = await Post.aggregate<{ _id: Types.ObjectId; count: number }>([
    { $match: { ...visibleContent, repostAncestors: { $in: ids } } },
    { $unwind: "$repostAncestors" },
    { $match: { repostAncestors: { $in: ids } } },
    { $project: { _id: "$repostAncestors" } },
    { $unionWith: {
      coll: Message.collection.name,
      pipeline: [
        { $match: {
          "repost.post": { $exists: true },
          $or: [{ repostAncestors: { $in: ids } }, { repostAncestors: { $exists: false } }],
        } },
        { $lookup: {
          from: Post.collection.name,
          localField: "repost.post",
          foreignField: "_id",
          pipeline: [{ $project: { repostAncestors: 1 } }],
          as: "source",
        } },
        { $project: {
          ancestors: { $ifNull: [
            "$repostAncestors",
            { $concatArrays: [
              { $ifNull: [{ $arrayElemAt: ["$source.repostAncestors", 0] }, []] },
              ["$repost.post"],
            ] },
          ] },
        } },
        { $unwind: "$ancestors" },
        { $match: { ancestors: { $in: ids } } },
        { $project: { _id: "$ancestors" } },
      ],
    } },
    { $group: { _id: "$_id", count: { $sum: 1 } } },
  ]);
  return new Map(rows.map((row) => [String(row._id), row.count]));
}

/** The root includes direct likes and each distinct account that liked any surviving descendant. */
export function reactionSource(post: Pick<PopulatedPost, "_id" | "repostAncestors" | "repost">) {
  return post.repost ? post.repostAncestors?.[0] ?? post.repost.post : post._id;
}
