import { contentModerationFields } from "./moderationFields.js";
import { Schema, model } from "mongoose";
import { COMMENT_MAX_LENGTH } from "@commune/shared";

const commentSchema = new Schema(
  {
    ...contentModerationFields,
    post: { type: Schema.Types.ObjectId, ref: "Post", required: true },
    author: { type: Schema.Types.ObjectId, ref: "User", required: true },
    content: { type: String, default: "", trim: true, maxlength: COMMENT_MAX_LENGTH },
    imageUrls: { type: [String], default: [] },
    musicTrackIds: { type: [{ type: Schema.Types.ObjectId, ref: "MusicTrack" }], default: [] },
    parent: { type: Schema.Types.ObjectId, ref: "Comment" },
    mention: { name: { type: String }, username: { type: String } },
  },
  { timestamps: true },
);

commentSchema.index({ post: 1, _id: 1 });
commentSchema.index({ post: 1, parent: 1 });
commentSchema.index({ imageUrls: 1 }, { sparse: true });
commentSchema.index({ moderationState: 1, _id: -1 });
commentSchema.index({ moderationReviewPending: 1, _id: -1 }, { partialFilterExpression: { moderationState: "hidden", moderationReviewPending: true } });

export const Comment = model("Comment", commentSchema);
