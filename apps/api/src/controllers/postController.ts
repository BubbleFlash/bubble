import mongoose from "mongoose";
import type { Request, Response } from "express";
import { COMMENTS_PAGE_SIZE, COMMUNITY_POST_LENGTH, FREE_POST_LENGTH } from "@commune/shared";
import type { CommentReactionDTO, CreatedCommentDTO, CreateCommentInput, CreateRepostInput, Page, PollVotersQuery, PostDTO, UpdateCommunityPostInput } from "@commune/shared";
import { changeContent } from "../services/moderationService.js";
import { visibleContent } from "../models/moderationFields.js";
import { Comment } from "../models/Comment.js";
import { CommentLike } from "../models/CommentLike.js";
import { Follow } from "../models/Follow.js";
import { Community } from "../models/Community.js";
import { Like } from "../models/Like.js";
import { Membership } from "../models/Membership.js";
import { Post } from "../models/Post.js";
import { emitToUsers, onlineUsers } from "../services/realtime.js";
import { notify, notifyRepost } from "../services/notificationService.js";
import { removePost } from "../services/moderationService.js";
import { canManageCommunityPost, communityMembership, communityPermissions, communityRole, meetsCommunityRole } from "../services/communityAccess.js";
import { deleteUploadIfUnused } from "../services/uploadService.js";
import { PostView } from "../models/PostView.js";
import { User } from "../models/User.js";
import { FeedSettings } from "../models/FeedSettings.js";
import { cancelPollVote, closePoll, deletePollVotes, listPollVoters, newPoll, pollScope, presentPolls, voteInPoll } from "../services/polls.js";
import { locked } from "../services/writeLocks.js";
import { groupUserScope, interactionMap, permitPost, postDenial, postScope, requireCommunityInteraction } from "../services/interactionAccess.js";
import { loadPostMusic, validateMusicTrackIds } from "../services/postMusic.js";
import { dimensionsFor, loadImageDimensions } from "../services/imageDimensions.js";
import { resolveCommentMentions } from "../services/commentMentions.js";
import { AUTHOR_FIELDS, COMMUNITY_FIELDS, loadPost, loadReadablePostAuthor, readablePostFilter } from "../services/postAccess.js";
import { presentReposts, reactionSource, repostCounts, validateRepostSource } from "../services/repostService.js";
import { badRequest, conflict, forbidden, notFound } from "../utils/errors.js";
import {
  toCommentDTO,
  toPostDTO,
  type PopulatedComment,
  type PopulatedPost,
} from "../utils/serializers.js";

const param = (req: Request, name: string): string => {
  const value = req.params[name];
  if (!value || !mongoose.isValidObjectId(value)) throw badRequest("Invalid id");
  return value;
};

async function likedSet(userId: string, postIds: mongoose.Types.ObjectId[]) {
  const likes = await Like.find({ user: userId, post: { $in: postIds } })
    .select("post")
    .lean();
  return new Set(likes.map((l) => l.post.toString()));
}

/** Turns readable posts into DTOs with reactions and quotes for this viewer. */
export async function presentPosts(userId: string | undefined, posts: PopulatedPost[], viewerRole?: Request["userRole"]): Promise<PostDTO[]> {
  if (!posts.length) return [];
  const ids = posts.map((post) => post._id);
  const communityIds = new Map(posts.flatMap((post) => post.community?._id && !post.community.creator?.equals(userId)
    ? [[String(post.community._id), post.community._id] as const] : []));
  const shareTargets = [...new Map(posts.filter((post) => post.repost).map((post) => {
    const target = reactionSource(post);
    return [String(target), target] as const;
  })).values()];
  const [liked, online, counts, previews, music, memberships, readableTargets, viewer, dimensions, polls, denials] = await Promise.all([
    userId ? likedSet(userId, ids) : new Set<string>(),
    onlineUsers(posts.map((post) => post.author._id.toString())),
    repostCounts(ids),
    presentReposts(posts.map((post) => post.repost), userId),
    loadPostMusic(posts),
    userId && communityIds.size
      ? Membership.find({ user: userId, community: { $in: [...communityIds.values()] } }).select("community").lean()
      : [],
    shareTargets.length ? readablePostFilter(userId).then(async (filter) => {
      const rows = await Post.find({ ...filter, _id: { $in: shareTargets } }).select("_id").lean();
      return rows.map((row) => row._id);
    }) : [],
    userId && posts.some((post) => post.hideAuthor && post.community) ? User.findById(userId).select("role").lean() : null,
    loadImageDimensions(posts),
    presentPolls("post", posts, userId),
    interactionMap(userId, posts),
  ]);
  const membershipIds = new Map(memberships.map((row) => [String(row.community), row._id]));
  const readable = new Set(readableTargets.map(String));
  return posts.map((p, index) => {
    const key = p._id.toString();
    const root = String(reactionSource(p));
    const accessible = !p.repost || readable.has(root);
    const role = p.community && userId ? communityRole(p.community, userId, membershipIds.get(String(p.community._id))) : null;
    const canManage = p.community && canManageCommunityPost(p.community, role, p.author._id.equals(userId));
    const revealAuthor = !p.hideAuthor || !p.community || p.author._id.equals(userId) || viewer?.role === "admin" || viewer?.role === "moderator" || meetsCommunityRole(role, "editor");
    const denial = userId ? denials.get(postScope(p, userId)) : undefined;
    const poll = polls.get(key);
    if (poll && denial) { poll.canVote = false; poll.canClose = false; }
    const dto = toPostDTO(p, liked.has(key), music.get(key), online.has(p.author._id.toString()));
    if (!revealAuthor) dto.author = { id: "", username: "", displayName: "Автор скрыт", avatarUrl: null, plus: false };
    return {
      ...dto,
      imageDimensions: dimensionsFor(p, dimensions),
      ...(poll ? { poll } : {}),
      ...(denial ? { interactionDenied: denial } : {}),
      likeCount: p.likeCount,
      ...(p.repost ? { likePostId: accessible ? root : key } : {}),
      repostCount: counts.get(key) ?? 0,
      repost: previews[index],
      ...(viewerRole === "juniorModerator" && userId !== String(p.author._id) && (p.author.role ?? "user") === "user" && { canHideForReview: true }),
      ...(userId && p.community ? { communityActions: { edit: !denial && Boolean(canManage), delete: !denial && Boolean(canManage) } } : {}),
    };
  });
}

/**
 * Sends one cursor-paginated page of posts matching `baseFilter`.
 * Expects validated pagination params in res.locals.query (see the validate middleware).
 */
export async function sendPostPage(
  req: Request,
  res: Response,
  baseFilter: Record<string, unknown>,
  pin?: { id?: mongoose.Types.ObjectId | null; canPin: boolean; global?: boolean },
) {
  const { cursor, limit } = (res.locals as { query: { cursor?: string; limit: number } }).query;
  if (cursor && !mongoose.isValidObjectId(cursor)) throw badRequest("Invalid cursor");

  const accessFilter = await readablePostFilter(req.userId);
  const pinnedId = pin?.id;
  const pinned = !cursor && pinnedId ? await Post.findOne({ ...baseFilter, ...accessFilter, _id: pinnedId })
    .populate("author", AUTHOR_FIELDS).populate("community", COMMUNITY_FIELDS).lean() as unknown as PopulatedPost | null : null;
  const filter = {
    ...baseFilter,
    ...accessFilter,
    ...(pin?.global ? { $nor: [{ repost: { $ne: null }, content: { $not: /\S/ } }] } : {}),
    ...((cursor || pinnedId) && { _id: { ...(cursor && { $lt: cursor }), ...(pinnedId && { $ne: pinnedId }) } }),
  };
  const rows = (await Post.find(filter)
    .sort({ _id: -1 })
    .limit(limit + 1 - (pinned ? 1 : 0))
    .populate("author", AUTHOR_FIELDS)
    .populate("community", COMMUNITY_FIELDS)
    .lean()) as unknown as PopulatedPost[];

  const capacity = limit - (pinned ? 1 : 0);
  const hasMore = rows.length > capacity;
  const posts = rows.slice(0, capacity);
  const items = await presentPosts(req.userId!, pinned ? [pinned, ...posts] : posts, req.userRole);
  const body: Page<PostDTO> = {
    items: items.map((item) => ({ ...item, ...(pin ? {
      pinned: item.id === pinned?._id.toString(),
      canPin: pin.canPin,
    } : {}) })),
    nextCursor: hasMore ? (posts[posts.length - 1]?._id.toString() ?? "ffffffffffffffffffffffff") : null,
  };
  res.json(body);
}

export async function listPosts(req: Request, res: Response) {
  const { feed } = (res.locals as { query: { feed: "all" | "following" } }).query;

  const baseFilter: Record<string, unknown> = {};
  const viewer = await User.findById(req.userId).select("mutedUsers mutedCommunities").lean();
  baseFilter.$and = [{ $or: [{ community: { $ne: null } }, { author: { $nin: viewer?.mutedUsers ?? [] } }] }, { community: { $nin: viewer?.mutedCommunities ?? [] } }];
  if (feed === "following") {
    const [follows, memberships] = await Promise.all([
      Follow.find({ follower: req.userId }).select("following").lean(),
      Membership.find({ user: req.userId }).select("community").lean(),
    ]);
    const communities = await Community.find({ $or: [
      { creator: req.userId },
      { _id: { $in: memberships.map((membership) => membership.community) },
        departingMemberships: { $nin: memberships.map((membership) => membership._id) } },
    ] }).select("_id").lean();
    (baseFilter.$and as object[]).push({ $or: [
      { community: null, author: { $in: [...follows.map((follow) => follow.following), req.userId] } },
      { community: { $in: communities.map((community) => community._id) } },
    ] });
  }
  const globalPin = feed === "all" ? await FeedSettings.findById("main-feed").lean() : null;
  await sendPostPage(req, res, baseFilter, feed === "all" ? { id: globalPin?.pinnedPost, canPin: req.userRole === "admin", global: true } : undefined);
}

export async function getFeedPin(_req: Request, res: Response) {
  const settings = await FeedSettings.findById("main-feed").lean();
  res.json({ postId: settings?.pinnedPost?.toString() ?? null });
}

export async function pinFeedPost(req: Request, res: Response) {
  const id = param(req, "id");
  if (req.method === "DELETE") {
    await FeedSettings.updateOne({ _id: "main-feed", pinnedPost: id }, { $unset: { pinnedPost: 1 } });
  } else {
    await loadReadablePostAuthor(id, req.userId!);
    await FeedSettings.updateOne({ _id: "main-feed" }, { $set: { pinnedPost: id } }, { upsert: true });
  }
  res.status(204).end();
}

export async function getPost(req: Request, res: Response) {
  const post = await loadPost(param(req, "id"), req.userId!);
  const [dto] = await presentPosts(req.userId, [post], req.userRole);
  res.json(dto);
}

async function postingCommunity(userId: string, slug?: string | null) {
  if (!slug) return null;
  const community = await Community.findOne({ slug }).select(COMMUNITY_FIELDS).lean();
  if (!community) throw notFound("Community not found");
  await requireCommunityInteraction(userId, community._id);
  const { role } = await communityMembership(community, userId);
  if (!meetsCommunityRole(role, communityPermissions(community).publish)) {
    throw forbidden("You cannot publish in this community");
  }
  return community._id.toString();
}

export async function createPost(req: Request, res: Response) {
  const communityId = await postingCommunity(req.userId!, req.body.community);
  await locked(communityId ? [groupUserScope(communityId, req.userId!)] : [], async () => {
    if (communityId) await requireCommunityInteraction(req.userId!, communityId);
    const musicTrackIds: string[] = req.body.musicTrackIds ?? [];
    await validateMusicTrackIds(musicTrackIds);
    const created = await Post.create({
      author: req.userId,
      community: communityId,
      hideAuthor: Boolean(communityId && req.body.hideAuthor),
      adult: Boolean(req.body.adult),
      content: req.body.content,
      visibility: req.body.visibility,
      imageUrl: req.body.imageUrls?.[0] ?? req.body.imageUrl ?? null,
      imageUrls: req.body.imageUrls ?? (req.body.imageUrl ? [req.body.imageUrl] : []),
      musicTrackIds,
      poll: newPoll(req.body.poll),
    });
    const post = await loadPost(created._id.toString(), req.userId!);
    const [music, online, dimensions, polls] = await Promise.all([
      loadPostMusic([post]),
      onlineUsers([post.author._id.toString()]),
      loadImageDimensions([post]),
      presentPolls("post", [post], req.userId),
    ]);
    const role = post.community ? (await communityMembership(post.community, req.userId!)).role : null;
    const canManage = post.community && canManageCommunityPost(post.community, role, true);
    res.status(201).json({
      ...toPostDTO(post, false, music.get(post._id.toString()), online.has(post.author._id.toString())),
      imageDimensions: dimensionsFor(post, dimensions),
      ...(post.poll ? { poll: polls.get(String(post._id)) } : {}),
      repostCount: 0,
      ...(post.community ? { communityActions: { edit: Boolean(canManage), delete: Boolean(canManage) } } : {}),
    });
  });
}

export async function createRepost(req: Request, res: Response) {
  const userId = req.userId!;
  const { source, content, community } = req.body as CreateRepostInput;
  const [validated, communityId] = await Promise.all([
    validateRepostSource(source, userId),
    postingCommunity(userId, community),
  ]);
  const original = validated.post;
  await locked([postScope(original, userId), ...(communityId ? [groupUserScope(communityId, userId)] : [])], async () => {
    await permitPost(original, userId);
    if (communityId) await requireCommunityInteraction(userId, communityId);
    const ancestors = [...(original.repostAncestors ?? []), original._id];
    const created = await Post.create({
      author: userId,
      community: communityId,
      content,
      repost: source,
      repostAncestors: ancestors,
    });
    await notifyRepost(validated, userId, created._id);
    const post = await loadPost(String(created._id), userId);
    const [dto] = await presentPosts(userId, [post], req.userRole);
    res.status(201).json(dto);
  });
}

export async function deletePost(req: Request, res: Response) {
  const id = param(req, "id");
  const post = await Post.findOne({ _id: id, ...visibleContent }).select("author community").lean();
  if (!post) throw notFound("Post not found");
  const mine = post.author.equals(req.userId);
  await locked([pollScope("post", id), ...(post.community ? [groupUserScope(post.community, req.userId!)] : [])], async () => {
    if (req.userRole !== "admin") {
      if (post.community) {
        await requireCommunityInteraction(req.userId!, post.community);
        const community = await Community.findById(post.community).select(COMMUNITY_FIELDS).lean();
        const role = community ? (await communityMembership(community, req.userId!)).role : null;
        if (!community || !canManageCommunityPost(community, role, mine)) {
          throw forbidden("You cannot delete this community post");
        }
      } else if (!mine) {
        throw forbidden("You can only delete your own posts");
      }
    }

    if (req.userRole === "admin" && !mine) {
      await changeContent("post", id, "removed", { id: req.userId!, role: "admin" }, "Удаление из карточки записи");
    } else {
      await removePost(id, req.userId);
    }
    res.status(204).end();
  });
}

export async function updatePost(req: Request, res: Response) {
  const id = param(req, "id");
  const userId = req.userId!;
  const post = await loadPost(id, userId);
  await locked([postScope(post, userId)], async () => {
    await permitPost(post, userId);
    const role = post.community ? (await communityMembership(post.community, userId)).role : null;
    const personal = !post.community;
    if (personal && (!post.author._id.equals(userId) || Date.now() - post.createdAt.getTime() >= 5 * 60_000)) throw forbidden("The editing period has expired or you are not the author");
    if (!personal && !canManageCommunityPost(post.community!, role, post.author._id.equals(userId))) throw forbidden("You cannot edit this community post");

    const { content, imageUrls, musicTrackIds, hideAuthor, adult } = req.body as UpdateCommunityPostInput;
    const maxLength = personal ? FREE_POST_LENGTH : COMMUNITY_POST_LENGTH;
    if (content !== undefined && content.length > maxLength) throw badRequest(`Posts here can have up to ${maxLength} characters`);
    if (personal && hideAuthor !== undefined) throw badRequest("Invalid personal post settings");
    const images = imageUrls ?? (post.imageUrls?.length ? post.imageUrls : post.imageUrl ? [post.imageUrl] : []);
    const music = musicTrackIds ?? post.musicTrackIds ?? [];
    if (!(content ?? post.content) && !images.length && !music.length && !post.repost && !post.poll) {
      throw badRequest("Write something or attach a file");
    }
    if (musicTrackIds) {
      const existing = new Set(post.musicTrackIds?.map(String));
      await validateMusicTrackIds(musicTrackIds.filter((trackId) => !existing.has(trackId)));
    }
    const previous = await Post.findOneAndUpdate(
      { _id: id, community: post.community?._id ?? null, updatedAt: post.updatedAt ?? { $exists: false }, ...(personal ? { createdAt: { $gt: new Date(Date.now() - 5 * 60_000) } } : {}) },
      { $set: {
        ...(content === undefined ? {} : { content }),
        ...(hideAuthor === undefined ? {} : { hideAuthor }),
        ...(adult === undefined ? {} : { adult }),
        ...(imageUrls ? { imageUrls, imageUrl: imageUrls[0] ?? null } : {}),
        ...(musicTrackIds ? { musicTrackIds } : {}),
      } },
      { runValidators: true },
    ).lean();
    if (!previous) throw conflict("This post changed. Refresh and try again.");
    if (imageUrls) {
      const removed = new Set([previous.imageUrl, ...(previous.imageUrls ?? [])]);
      await Promise.all([...removed].filter((url): url is string => Boolean(url && !imageUrls.includes(url))).map((url) => deleteUploadIfUnused(url)));
    }
    const updated = await loadPost(id, userId);
    const [dto] = await presentPosts(userId, [updated], req.userRole);
    res.json(dto);
  });
}

/** Vote only through the same visibility check as the post itself. */
export async function votePoll(req: Request, res: Response) {
  const me = req.userId!;
  const id = param(req, "id");
  const target = await loadPost(id, me);
  await locked([pollScope("post", id), postScope(target, me)], async () => {
    const post = await loadPost(id, me);
    await permitPost(post, me);
    const poll = req.method === "DELETE" ? await cancelPollVote("post", post, me)
      : req.method === "PATCH" ? await closePoll("post", post, me)
      : await voteInPoll("post", post, me, req.body.options ?? [req.body.option]);
    if (!await Post.exists({ _id: post._id, "poll.question": { $exists: true } })) {
      await deletePollVotes("post", post._id);
      throw notFound("Poll not found");
    }
    // The author must receive fresh counts even when they have never voted.
    await emitToUsers([post.author._id], "poll:changed", { postId: id });
    res.json(poll);
  });
}
export async function pollVoters(req: Request, res: Response) {
  const post = await loadPost(param(req, "id"), req.userId!);
  res.json(await listPollVoters("post", post, req.userId!, res.locals.query as PollVotersQuery));
}

/** Each post has its own reaction; liking a repost also likes the original. */
export async function setPostLike(req: Request, res: Response) {
  const user = req.userId!;
  const requested = await loadPost(param(req, "id"), user);
  const root = reactionSource(requested);
  const original = requested.repost
    ? await Post.findOne({ ...await readablePostFilter(user), _id: root }).select("author community").lean()
    : null;
  await locked([postScope(requested, user), ...(original ? [postScope(original, user)] : [])], async () => {
    await permitPost(requested, user);
    const originalAllowed = original && !await postDenial(original, user);
    const addLike = async (post: mongoose.Types.ObjectId, author: mongoose.Types.ObjectId) => {
      const direct = { post, user };
      try {
        const result = await Like.updateOne(direct, { $setOnInsert: direct }, { upsert: true });
        if (result.upsertedCount) {
          await Post.updateOne({ _id: post }, { $inc: { likeCount: 1 } });
          await notify({ user: author, actor: user, type: "like", post: String(post) });
        }
      } catch (err) {
        // A concurrent request already created the like; treat as success.
        if ((err as { code?: number }).code !== 11000) throw err;
      }
    };
    const direct = { post: requested._id, user };
    if (req.method === "DELETE") {
      const result = await Like.deleteOne(direct);
      if (result.deletedCount) await Post.updateOne({ _id: requested._id }, { $inc: { likeCount: -1 } });
    } else if (req.method === "PUT") {
      await addLike(requested._id, requested.author._id);
      if (originalAllowed && original) await addLike(root, original.author);
    } else if (await Like.exists(direct)) {
      const result = await Like.deleteOne(direct);
      if (result.deletedCount) await Post.updateOne({ _id: requested._id }, { $inc: { likeCount: -1 } });
    } else {
      await addLike(requested._id, requested.author._id);
      if (originalAllowed && original) await addLike(root, original.author);
    }

    const post = await loadPost(String(requested._id), user);
    const [dto] = await presentPosts(user, [post], req.userRole);
    res.json(dto);
  });
}

function loadCommentLikes(ids: mongoose.Types.ObjectId[], viewer: mongoose.Types.ObjectId) {
  return CommentLike.aggregate<{ _id: mongoose.Types.ObjectId; count: number; mine: number }>([
    { $match: { comment: { $in: ids } } },
    { $group: { _id: "$comment", count: { $sum: 1 }, mine: { $max: { $cond: [{ $eq: ["$user", viewer] }, 1, 0] } } } },
  ]);
}

export async function listComments(req: Request, res: Response) {
  const id = param(req, "id");
  await loadReadablePostAuthor(id, req.userId!);
  const { before } = req.query;
  if (before !== undefined && (typeof before !== "string" || !mongoose.isObjectIdOrHexString(before))) {
    throw badRequest("Invalid comment cursor");
  }
  const comments = (await Comment.find({ post: id, ...visibleContent, ...(before ? { _id: { $lt: before } } : {}) })
    .sort({ _id: -1 })
    .limit(COMMENTS_PAGE_SIZE)
    .populate("author", AUTHOR_FIELDS)
    .lean()) as unknown as PopulatedComment[];
  const focus = req.query.comment;
  if (!before && typeof focus === "string" && mongoose.isObjectIdOrHexString(focus) &&
      !comments.some((comment) => String(comment._id) === focus)) {
    const linkedComment = (await Comment.findOne({ _id: focus, post: id, ...visibleContent })
      .populate("author", AUTHOR_FIELDS)
      .lean()) as unknown as PopulatedComment | null;
    if (linkedComment) comments.push(linkedComment);
  }
  const ids = comments.map(({ _id }) => _id);
  const viewer = new mongoose.Types.ObjectId(req.userId!);
  const [likes, replies] = ids.length ? await Promise.all([
    loadCommentLikes(ids, viewer),
    Comment.aggregate<{ _id: mongoose.Types.ObjectId; count: number }>([
      { $match: { post: new mongoose.Types.ObjectId(id), parent: { $in: ids } } },
      { $group: { _id: "$parent", count: { $sum: 1 } } },
    ]),
  ]) : [[], []];
  const likesById = new Map(likes.map((like) => [String(like._id), like]));
  const repliesById = new Map(replies.map((reply) => [String(reply._id), reply.count]));
  const [music, dimensions] = await Promise.all([
    loadPostMusic(comments), loadImageDimensions(comments), resolveCommentMentions(comments),
  ]);
  comments.sort((a, b) => String(a._id).localeCompare(String(b._id)));
  res.json(comments.map((comment) => {
    const key = String(comment._id);
    const like = likesById.get(key);
    return { ...toCommentDTO(comment, like?.count, Boolean(like?.mine), repliesById.get(key)),
      imageDimensions: dimensionsFor(comment, dimensions), musicAttachments: music.get(key) ?? [],
      ...(req.userRole === "juniorModerator" && req.userId !== String(comment.author._id) && (comment.author.role ?? "user") === "user" && { canHideForReview: true }) };
  }));
}

export async function addComment(req: Request, res: Response) {
  const id = param(req, "id");
  const target = await loadPost(id, req.userId!);
  await locked([postScope(target, req.userId!)], async () => {
    await permitPost(target, req.userId!);
    const author = target.author._id;

    const { content, parentId, mention, imageUrls = [], musicTrackIds = [] } = req.body as CreateCommentInput;
    await validateMusicTrackIds(musicTrackIds);
    const parent = parentId ? await Comment.findOne({ _id: parentId, post: id, ...visibleContent }).select("author").lean() : null;
    if (parentId && !parent) throw notFound("Comment not found");
    let recipient: { name: string; username: string } | undefined;
    if (mention && parent && content.startsWith(`${mention},`)) {
      const user = await User.findById(parent.author).select("username displayName").lean();
      if (user && mention === (user.displayName || user.username)) recipient = { name: mention, username: user.username };
    }
    const created = await Comment.create({ post: id, author: req.userId, content, imageUrls, musicTrackIds, parent: parentId, mention: recipient });
    const updated = await Post.findOneAndUpdate({ _id: id }, { $inc: { commentCount: 1 } }, { new: true })
      .select("commentCount").lean();
    const actor = req.userId!;
    const events = [];
    if (parent) events.push(notify({ user: parent.author, actor, type: "comment", post: id, comment: created._id }));
    if (!parent?.author.equals(author)) events.push(notify({ user: author, actor, type: "comment", post: id, comment: created._id, postComment: true }));
    await Promise.all(events);

    const comment = (await Comment.findById(created._id)
      .populate("author", AUTHOR_FIELDS)
      .lean()) as unknown as PopulatedComment;
    const [music, dimensions] = await Promise.all([loadPostMusic([comment]), loadImageDimensions([comment])]);
    res.status(201).json({ ...toCommentDTO(comment), postCommentCount: updated?.commentCount, imageDimensions: dimensionsFor(comment, dimensions),
      musicAttachments: music.get(String(comment._id)) ?? [] } satisfies CreatedCommentDTO);
  });
}

export async function deleteComment(req: Request, res: Response) {
  const post = param(req, "id");
  const comment = param(req, "commentId");
  const subject = await loadPost(post, req.userId!);
  await locked([postScope(subject, req.userId!)], async () => {
    await permitPost(subject, req.userId!);
    const removed = await Comment.findOneAndDelete({ _id: comment, post, author: req.userId!, ...visibleContent });
    if (!removed) throw notFound("Comment not found");
    await Promise.all([
      Post.updateOne({ _id: post, commentCount: { $gt: 0 } }, { $inc: { commentCount: -1 } }),
      CommentLike.deleteMany({ comment }),
    ]);
    res.status(204).end();
  });
}

export async function setCommentLike(req: Request, res: Response) {
  const post = param(req, "id");
  const comment = param(req, "commentId");
  const postRow = await loadPost(post, req.userId!);
  await locked([postScope(postRow, req.userId!)], async () => {
    await permitPost(postRow, req.userId!);
    const target = await Comment.findOne({ _id: comment, post, ...visibleContent }).select("author").lean();
    if (!target) throw notFound("Comment not found");
    const filter = { post, comment, user: req.userId! };
    const returnReaction = req.query.reaction === "1";
    if (req.method === "DELETE") {
      await CommentLike.deleteOne(filter);
    } else {
      let added = false;
      try {
        const result = await CommentLike.updateOne(filter, { $setOnInsert: filter }, { upsert: true });
        added = result.upsertedCount > 0;
      } catch (err) {
        if ((err as { code?: number }).code !== 11000) throw err;
      }
      // A post deletion racing with the upsert must not leave an orphan reaction.
      if (!await Comment.exists({ _id: comment, post })) {
        await CommentLike.deleteOne(filter);
        if (returnReaction) throw notFound("Comment not found");
      } else if (added) await notify({ user: target.author, actor: req.userId!, type: "like", post, comment });
    }
    if (!returnReaction) {
      res.status(204).end();
      return;
    }
    const [saved] = await loadCommentLikes([new mongoose.Types.ObjectId(comment)], new mongoose.Types.ObjectId(filter.user));
    res.json({ likeCount: saved?.count ?? 0, likedByMe: Boolean(saved?.mine) } satisfies CommentReactionDTO);
  });
}

/**
 * Counts a view of a post: once per viewer per day, never the author's own. Called by the web
 * app when a post page is opened; powers the Insights dashboard.
 */
export async function trackView(req: Request, res: Response) {
  const id = param(req, "id");
  const author = await loadReadablePostAuthor(id, req.userId!);
  if (author.toString() !== req.userId) {
    const day = new Date().toISOString().slice(0, 10);
    const result = await PostView.updateOne(
      { post: id, viewer: req.userId, day },
      { $setOnInsert: { author, createdAt: new Date() } },
      { upsert: true },
    );
    if (result.upsertedCount > 0) await Post.updateOne({ _id: id }, { $inc: { viewCount: 1 } });
  }
  res.status(204).end();
}
