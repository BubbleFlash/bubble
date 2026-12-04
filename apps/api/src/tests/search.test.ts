import mongoose from "mongoose";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { searchQuerySchema } from "@commune/shared";
import { createApp } from "../app.js";
import { Like } from "../models/Like.js";
import { Post } from "../models/Post.js";
import { Follow } from "../models/Follow.js";
import { User } from "../models/User.js";
import { PeopleSearchSnapshot } from "../models/PeopleSearchSnapshot.js";
import { escapeRegex } from "../utils/regex.js";
import { signAccessToken } from "../utils/tokens.js";

const app = createApp();
const ME = new mongoose.Types.ObjectId().toString();
const auth = { Authorization: `Bearer ${signAccessToken(ME)}` };

afterEach(() => {
  vi.restoreAllMocks();
});

/** Mimics the Mongoose query chain: every step returns the same object, `lean` resolves. */
function queryChain(result: unknown) {
  const chain: Record<string, unknown> = {};
  for (const step of ["sort", "skip", "limit", "select", "populate"]) {
    chain[step] = vi.fn(() => chain);
  }
  chain.lean = () => Promise.resolve(result);
  return chain;
}

describe("escapeRegex", () => {
  it("neutralises regex characters", () => {
    expect(escapeRegex("a.b*c")).toBe("a\\.b\\*c");
    expect(new RegExp(`^${escapeRegex("(x)+")}`).test("(x)+")).toBe(true);
  });
});

describe("searchQuerySchema", () => {
  it("trims, requires 2+ characters and bounds the page", () => {
    expect(searchQuerySchema.parse({ q: "  sam  " })).toEqual({ q: "sam", page: 1 });
    expect(searchQuerySchema.safeParse({ q: "a" }).success).toBe(false);
    expect(searchQuerySchema.safeParse({ q: "x".repeat(51) }).success).toBe(false);
    expect(searchQuerySchema.safeParse({ q: "sam", page: "11" }).success).toBe(false);
  });
});

describe("search routes", () => {
  it("require a login", async () => {
    expect((await request(app).get("/api/search/users?q=sam")).status).toBe(401);
    expect((await request(app).get("/api/search/posts?q=sam")).status).toBe(401);
  });

  it("reject a missing or too-short query", async () => {
    expect((await request(app).get("/api/search/users").set(auth)).status).toBe(400);
    expect((await request(app).get("/api/search/posts?q=a").set(auth)).status).toBe(400);
  });
});

describe("GET /api/search/users", () => {
  it("matches usernames by escaped prefix and hides suspended accounts", async () => {
    const find = vi
      .spyOn(User, "find")
      .mockReturnValue(
        queryChain([
          { _id: new mongoose.Types.ObjectId(), username: "sam_dev", bio: "hi", avatarUrl: null },
        ]) as never,
      );
    const res = await request(app).get("/api/search/users?q=sa.m").set(auth);
    expect(res.status).toBe(200);
    expect(find).toHaveBeenCalledWith({
      deletionExpiresAt: null,
      anonymizedAt: null,
      $or: [
        { displayName: { $regex: "^sa\\.m", $options: "i" } },
        { username: { $regex: "^sa\\.m", $options: "i" } },
      ],
      banned: { $ne: true },
      $nor: expect.any(Array),
    });
    expect(res.body.items).toEqual([
      { id: expect.any(String), username: "sam_dev", bio: "hi", avatarUrl: null, plus: false, online: false },
    ]);
    expect(res.body.nextCursor).toBeNull();
  });

  it("reports a next page when there are more than 20 results", async () => {
    const rows = Array.from({ length: 21 }, (_, i) => ({
      _id: new mongoose.Types.ObjectId(),
      username: `sam${i}`,
      bio: "",
      avatarUrl: null,
    }));
    vi.spyOn(User, "find").mockReturnValue(queryChain(rows) as never);
    const res = await request(app).get("/api/search/users?q=sam").set(auth);
    expect(res.body.items).toHaveLength(20);
    expect(res.body.nextCursor).toBe("2");
  });
});

describe("GET /api/search/people", () => {
  it("requires authentication and validates the cursor", async () => {
    expect((await request(app).get("/api/search/people")).status).toBe(401);
    expect((await request(app).get("/api/search/people?cursor=invalid").set(auth)).status).toBe(400);
  });

  it("lists available people without a query and returns a cursor", async () => {
    const snapshotId = new mongoose.Types.ObjectId();
    vi.spyOn(PeopleSearchSnapshot, "create").mockResolvedValue({ _id: snapshotId, online: [] } as never);
    const rows = Array.from({ length: 21 }, (_, i) => ({ _id: new mongoose.Types.ObjectId(), username: `user${i}` }));
    const find = vi.spyOn(User, "find").mockReturnValue(queryChain(rows) as never);
    vi.spyOn(Follow, "find")
      .mockReturnValueOnce(queryChain([{ following: rows[0]!._id }]) as never)
      .mockReturnValueOnce(queryChain([{ follower: rows[1]!._id }]) as never);
    const res = await request(app).get("/api/search/people").set(auth);
    expect(res.status).toBe(200);
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ banned: { $ne: true }, $nor: expect.any(Array) }));
    expect(res.body.items).toHaveLength(20);
    expect(res.body.items[0]).toMatchObject({ followedByMe: true, followsMe: false });
    expect(res.body.items[1]).toMatchObject({ followedByMe: false, followsMe: true });
    expect(res.body.nextCursor).toBe(`${snapshotId}|0|${rows[19]!._id}`);
  });

  it("filters by escaped name prefix and cursor", async () => {
    const find = vi.spyOn(User, "find").mockReturnValue(queryChain([]) as never);
    vi.spyOn(Follow, "find").mockReturnValue(queryChain([]) as never);
    const cursor = new mongoose.Types.ObjectId().toString();
    const snapshotId = new mongoose.Types.ObjectId();
    vi.spyOn(PeopleSearchSnapshot, "findOne").mockReturnValue(queryChain({ _id: snapshotId, online: [] }) as never);
    const res = await request(app).get(`/api/search/people?q=a.b&cursor=${snapshotId}|1|${cursor}`).set(auth);
    expect(res.status).toBe(200);
    expect(find).toHaveBeenCalledWith(expect.objectContaining({
      _id: { $nin: [], $lt: new mongoose.Types.ObjectId(cursor) },
      $or: [{ displayName: { $regex: "^a\\.b", $options: "i" } }, { username: { $regex: "^a\\.b", $options: "i" } }],
    }));
  });
});

describe("GET /api/search/posts", () => {
  const author = { _id: new mongoose.Types.ObjectId(), username: "sam", avatarUrl: null };
  const base = {
    imageUrl: null,
    author,
    likeCount: 0,
    commentCount: 0,
    createdAt: new Date(),
  };

  it("uses a text search restricted to readable posts", async () => {
    vi.spyOn(Follow, "find").mockReturnValue(queryChain([]) as never);
    const free = { ...base, _id: new mongoose.Types.ObjectId(), content: "hello world" };
    const find = vi.spyOn(Post, "find").mockReturnValue(queryChain([free]) as never);
    vi.spyOn(Post, "aggregate").mockResolvedValue([] as never);
    vi.spyOn(Like, "find").mockReturnValue(queryChain([]) as never);

    const res = await request(app).get("/api/search/posts?q=hello").set(auth);
    expect(res.status).toBe(200);
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({ $text: { $search: "hello" }, priceCents: null, $or: [
        { visibility: { $nin: ["private", "friends"] } }, expect.objectContaining({ author: expect.any(String) }),
        { visibility: "friends", author: { $in: [] } },
      ] }),
      { score: { $meta: "textScore" } },
    );
    expect(res.body.items).toHaveLength(1);
  });

  it("orders hashtag results newest first with a stable tie-breaker before pagination", async () => {
    vi.spyOn(Follow, "find").mockReturnValue(queryChain([]) as never);
    const query = queryChain([]);
    const find = vi.spyOn(Post, "find").mockReturnValue(query as never);
    const res = await request(app).get("/api/search/posts").query({ q: "#Хэштег", page: 2 }).set(auth);
    expect(res.status).toBe(200);
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ $text: { $search: "#Хэштег" } }), undefined);
    expect(query.sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
    expect(query.skip).toHaveBeenCalledWith(20);
    expect(query.limit).toHaveBeenCalledWith(21);
  });
});
