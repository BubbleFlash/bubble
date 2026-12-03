import { describe, expect, it } from "vitest";
import { createPostSchema, createRepostSchema, updateCommunityPostSchema, createCommentSchema, sendMessageSchema, editMessageSchema } from "@commune/shared";
import { Comment } from "../models/Comment.js";
import { Message } from "../models/Message.js";
import { Post } from "../models/Post.js";
import { Types } from "mongoose";

describe("content length limits", () => {
  it("limits personal posts and reposts to 10000 and community posts to 20000 characters", () => {
    const author = new Types.ObjectId();
    const source = { post: author.toString() };
    for (const length of [10_000, 10_001, 20_000, 20_001]) {
      const content = "я".repeat(length);
      expect(createPostSchema.safeParse({ content }).success).toBe(length <= 10_000);
      expect(createPostSchema.safeParse({ content, community: null }).success).toBe(length <= 10_000);
      expect(createRepostSchema.safeParse({ content, source }).success).toBe(length <= 10_000);
      expect(createPostSchema.safeParse({ content, community: "test" }).success).toBe(length <= 20_000);
      expect(createRepostSchema.safeParse({ content, source, community: "test" }).success).toBe(length <= 20_000);
      expect(updateCommunityPostSchema.safeParse({ content }).success).toBe(length <= 20_000);
      expect(new Post({ author, community: new Types.ObjectId(), content }).validateSync() === undefined).toBe(length <= 20_000);
    }
  });

  it("enforces comment and message limits in both shared validation and models", () => {
    const id = new Types.ObjectId();
    for (const length of [1000, 1001]) {
      const content = "a".repeat(length);
      expect(createCommentSchema.safeParse({ content }).success).toBe(length === 1000);
      expect(new Comment({ author: id, post: id, content }).validateSync() === undefined).toBe(length === 1000);
    }
    for (const length of [2000, 2001]) {
      const text = "a".repeat(length);
      expect(sendMessageSchema.safeParse({ text }).success).toBe(length === 2000);
      expect(editMessageSchema.safeParse({ text }).success).toBe(length === 2000);
      expect(new Message({ sender: id, conversation: id, text }).validateSync() === undefined).toBe(length === 2000);
    }
  });
});
