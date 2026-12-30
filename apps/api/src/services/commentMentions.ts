import { displayNameOf } from "@commune/shared";
import { Comment } from "../models/Comment.js";
import { visibleContent } from "../models/moderationFields.js";
import type { PopulatedComment } from "../utils/serializers.js";

type Parent = Pick<PopulatedComment, "_id" | "post"> & {
  author: Pick<PopulatedComment["author"], "username" | "displayName"> | null;
};

/** Resolve only the validated salutation. The original comment stays unchanged in MongoDB. */
export async function resolveCommentMentions(comments: PopulatedComment[]) {
  const replies = comments.filter(c => c.parent && c.mention?.name && c.mention.username &&
    c.content.startsWith(`${c.mention.name},`));
  if (!replies.length) return;
  const parents = new Map<string, Parent>(comments.map(c => [String(c._id), c]));
  const missing = replies.filter(c => !parents.has(String(c.parent)));
  if (missing.length) {
    // Older pages and quoted comments may not include the parent. Batch them
    // and check the post again below before using any author's details.
    const extra = await Comment.find({
      _id: { $in: missing.map(c => c.parent) }, post: { $in: missing.map(c => c.post) }, ...visibleContent,
    }).select("post author").populate("author", "username displayName").lean<Parent[]>();
    for (const parent of extra) parents.set(String(parent._id), parent);
  }
  for (const reply of replies) {
    const parent = parents.get(String(reply.parent));
    if (!parent?.author || !parent.post.equals(reply.post)) continue;
    const name = displayNameOf(parent.author);
    reply.content = name + reply.content.slice(reply.mention!.name!.length);
    reply.mention = { name, username: parent.author.username };
  }
}
