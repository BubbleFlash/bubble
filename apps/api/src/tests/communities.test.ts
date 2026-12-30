import mongoose from "mongoose";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCommunitySchema, createPostSchema } from "@commune/shared";

// Removing a post touches many collections; here we only care that it was allowed.
vi.mock("../services/moderationService.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/moderationService.js")>()),
  removePost: vi.fn().mockResolvedValue(undefined),
}));

import { createApp } from "../app.js";
import { Community } from "../models/Community.js";
import { Membership } from "../models/Membership.js";
import { Post } from "../models/Post.js";
import { removePost } from "../services/moderationService.js";
import { signAccessToken } from "../utils/tokens.js";

const app = createApp();
const oid = () => new mongoose.Types.ObjectId();
const ME = oid().toString();
const OWNER = oid();
const auth = { Authorization: `Bearer ${signAccessToken(ME)}` };
const chain = (value: unknown) => ({ select: () => ({ lean: () => Promise.resolve(value) }) });

const community = (overrides = {}) => ({
  _id: oid(),
  slug: "typescript",
  name: "TypeScript",
  description: "All things TS",
  memberCount: 3,
  createdAt: new Date(),
  creator: OWNER,
  ...overrides,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("community schemas", () => {
  it("normalises and validates slugs and names", () => {
    expect(createCommunitySchema.parse({ slug: "  TypeScript ", name: "TypeScript" }).slug).toBe(
      "typescript",
    );
    for (const slug of ["ab", "has space", "x".repeat(25), "bad-dash"]) {
      expect(createCommunitySchema.safeParse({ slug, name: "Valid name" }).success).toBe(false);
    }
    expect(createCommunitySchema.safeParse({ slug: "okay", name: "ab" }).success).toBe(false);
  });

  it("lets a post name a community", () => {
    expect(createPostSchema.parse({ content: "Hi", community: "TypeScript" }).community).toBe(
      "typescript",
    );
  });
});

describe("POST /api/communities", () => {
  const body = { slug: "typescript", name: "TypeScript", description: "All things TS" };

  it("requires a login and valid input", async () => {
    expect((await request(app).post("/api/communities").send(body)).status).toBe(401);
    const bad = await request(app)
      .post("/api/communities")
      .set(auth)
      .send({ slug: "x", name: "y" });
    expect(bad.status).toBe(400);
  });

  it("creates the community and makes the creator its owner", async () => {
    vi.spyOn(Community, "exists").mockResolvedValue(null);
    const index = vi.spyOn(Community.collection, "createIndex").mockResolvedValue("unique_protected_community_slug");
    const created = community();
    const create = vi.spyOn(Community, "create").mockResolvedValue(created as never);

    const res = await request(app).post("/api/communities").set(auth).send(body);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ slug: "typescript", joinedByMe: true, myRole: "owner" });
    expect(index).toHaveBeenCalledWith({ slug: 1, slugProtected: 1 }, expect.objectContaining({
      unique: true, partialFilterExpression: { slugProtected: true },
    }));
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ slug: "typescript", slugProtected: true, creator: ME, memberCount: 1 }),
    );
  });

  it("answers 409 for a taken address, including a concurrent claim", async () => {
    vi.spyOn(Community.collection, "createIndex").mockResolvedValue("unique_protected_community_slug");
    const exists = vi.spyOn(Community, "exists").mockResolvedValueOnce({ _id: oid() } as never).mockResolvedValue(null);
    const create = vi.spyOn(Community, "create").mockRejectedValue(
      Object.assign(new Error("dup"), { code: 11000, keyPattern: { slug: 1, slugProtected: 1 } }),
    );
    expect((await request(app).post("/api/communities").set(auth).send({ ...body, slug: "TypeScript" })).status).toBe(409);
    expect(exists).toHaveBeenCalledWith({ slug: "typescript" });
    expect(create).not.toHaveBeenCalled();
    expect((await request(app).post("/api/communities").set(auth).send(body)).status).toBe(409);
    expect(create).toHaveBeenCalledOnce();
  });
});

describe("GET /api/communities", () => {
  it("pages past ties in popularity and combines the cursor with search and membership filters", async () => {
    const membership = { _id: oid(), community: oid() };
    vi.spyOn(Membership, "find").mockReturnValue(chain([membership]) as never);
    const data = Array.from({ length: 31 }, () => community({ memberCount: 7 }));
    const lean = vi.fn().mockResolvedValueOnce(data).mockResolvedValueOnce([data[30]]);
    const limit = vi.fn(() => ({ lean }));
    const sort = vi.fn(() => ({ limit }));
    const find = vi.spyOn(Community, "find").mockReturnValue({ sort } as never);
    const first = await request(app).get("/api/communities").query({ paged: "1", mine: "1", q: "type" }).set(auth);
    expect(first.status).toBe(200);
    expect(first.body.items).toHaveLength(30);
    const lastId = data[29]!._id;
    expect(first.body.nextCursor).toBe(`7:${lastId}`);
    expect(sort).toHaveBeenCalledWith({ memberCount: -1, _id: -1 });
    expect(limit).toHaveBeenCalledWith(31);

    const next = await request(app).get("/api/communities").query({ paged: "1", mine: "1", q: "type", cursor: first.body.nextCursor }).set(auth);
    expect(next.status).toBe(200);
    expect(next.body.items.map((row: { id: string }) => row.id)).toEqual([String(data[30]!._id)]);
    expect(next.body.nextCursor).toBeNull();
    expect(find).toHaveBeenLastCalledWith({ $and: [
      { $or: [{ creator: ME }, { _id: { $in: [membership.community] } }] },
      { $or: [{ slug: { $regex: "type", $options: "i" } }, { name: { $regex: "type", $options: "i" } }] },
      { $or: [{ memberCount: { $lt: 7 } }, { memberCount: 7, _id: { $lt: lastId } }] },
    ] });
    expect((await request(app).get("/api/communities?paged=1&cursor=invalid").set(auth)).status).toBe(400);
  });

  it("lists with my role, and searches with an escaped pattern", async () => {
    const c = community();
    vi.spyOn(Membership, "find").mockReturnValue(
      chain([{ _id: oid(), community: c._id, role: "member" }]) as never,
    );
    const find = vi.spyOn(Community, "find").mockReturnValue({
      sort: () => ({ limit: () => ({ lean: () => Promise.resolve([c]) }) }),
    } as never);

    const res = await request(app).get("/api/communities?q=type.script").set(auth);
    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({ slug: "typescript", joinedByMe: true, myRole: "member" });
    expect(find).toHaveBeenCalledWith({
      $or: [
        { slug: { $regex: "type\\.script", $options: "i" } },
        { name: { $regex: "type\\.script", $options: "i" } },
      ],
    });
  });
});

describe("joining and leaving", () => {
  it("404s for an unknown community", async () => {
    vi.spyOn(Community, "findOne").mockReturnValue({ lean: () => Promise.resolve(null) } as never);
    expect((await request(app).post("/api/communities/nope/join").set(auth)).status).toBe(404);
  });

  it("joins and counts the new member once", async () => {
    const c = community();
    vi.spyOn(Community, "findOne").mockReturnValue({ lean: () => Promise.resolve(c) } as never);
    vi.spyOn(Membership, "create").mockResolvedValue({} as never);
    const update = vi.spyOn(Community, "updateOne").mockResolvedValue({} as never);
    const res = await request(app).post("/api/communities/typescript/join").set(auth);
    expect(res.status).toBe(204);
    expect(update).toHaveBeenCalledWith({ _id: c._id }, { $inc: { memberCount: 1 } });
  });

  it("treats a repeated join as success without counting again", async () => {
    vi.spyOn(Community, "findOne").mockReturnValue({
      lean: () => Promise.resolve(community()),
    } as never);
    vi.spyOn(Membership, "create").mockRejectedValue(
      Object.assign(new Error("dup"), { code: 11000 }),
    );
    const update = vi.spyOn(Community, "updateOne").mockResolvedValue({} as never);
    const res = await request(app).post("/api/communities/typescript/join").set(auth);
    expect(res.status).toBe(204);
    expect(update).not.toHaveBeenCalled();
  });

  it("stops owners from leaving", async () => {
    vi.spyOn(Community, "findOne").mockReturnValue({
      lean: () => Promise.resolve(community({ creator: new mongoose.Types.ObjectId(ME) })),
    } as never);
    const res = await request(app).delete("/api/communities/typescript/join").set(auth);
    expect(res.status).toBe(400);
  });

  it("lets members leave and updates the count", async () => {
    const c = community();
    const membership = oid();
    vi.spyOn(Community, "findOne").mockReturnValue({ lean: () => Promise.resolve(c) } as never);
    vi.spyOn(Membership, "findOne").mockReturnValue(chain({ _id: membership }) as never);
    const remove = vi.spyOn(Membership, "deleteOne").mockResolvedValue({} as never);
    const update = vi.spyOn(Community, "updateOne").mockResolvedValue({ matchedCount: 1 } as never);
    const res = await request(app).delete("/api/communities/typescript/join").set(auth);
    expect(res.status).toBe(204);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ _id: c._id, creator: OWNER }), {
      $addToSet: { departingMemberships: membership },
      $unset: { [`managers.${membership}`]: "", [`managerNotes.${ME}`]: "" },
      $pull: { hiddenTeam: new mongoose.Types.ObjectId(ME) },
      $inc: { memberCount: -1, accessVersion: 1 },
    });
    expect(remove).toHaveBeenCalledWith({ _id: membership });
  });
});

describe("posting in a community", () => {
  it("is refused for non-members", async () => {
    vi.spyOn(Community, "findOne").mockReturnValue(chain({ _id: oid() }) as never);
    vi.spyOn(Membership, "findOne").mockReturnValue(chain(null) as never);
    const res = await request(app)
      .post("/api/posts")
      .set(auth)
      .send({ content: "Hello", community: "typescript" });
    expect(res.status).toBe(403);
  });

  it("404s for an unknown community", async () => {
    vi.spyOn(Community, "findOne").mockReturnValue(chain(null) as never);
    const res = await request(app)
      .post("/api/posts")
      .set(auth)
      .send({ content: "Hello", community: "nope" });
    expect(res.status).toBe(404);
  });
});

describe("deleting posts in a community", () => {
  const postId = oid().toString();

  it("lets the community owner remove someone else's post", async () => {
    vi.spyOn(Post, "findOne").mockReturnValue(chain({ author: oid(), community: oid() }) as never);
    vi.spyOn(Community, "findById").mockReturnValue(chain(community({ creator: new mongoose.Types.ObjectId(ME) })) as never);
    const res = await request(app).delete(`/api/posts/${postId}`).set(auth);
    expect(res.status).toBe(204);
    expect(removePost).toHaveBeenCalled();
  });

  it("still refuses everyone else", async () => {
    vi.mocked(removePost).mockClear();
    vi.spyOn(Post, "findOne").mockReturnValue(chain({ author: oid(), community: oid() }) as never);
    vi.spyOn(Community, "findById").mockReturnValue(chain(community()) as never);
    vi.spyOn(Membership, "findOne").mockReturnValue(chain({ _id: oid(), role: "owner" }) as never);
    const res = await request(app).delete(`/api/posts/${postId}`).set(auth);
    expect(res.status).toBe(403);
    expect(removePost).not.toHaveBeenCalled();
  });
});

describe("community management permissions", () => {
  const base = "/api/communities/typescript";
  const owner = { Authorization: `Bearer ${signAccessToken(String(OWNER))}` };
  const target = oid();
  const member = oid();

  it("does not let administrators promote themselves or other members, or change permission thresholds", async () => {
    const c = community({ managers: { [String(member)]: "admin" } });
    vi.spyOn(Community, "findOne").mockReturnValue({ lean: () => Promise.resolve(c) } as never);
    vi.spyOn(Membership, "findOne").mockReturnValue(chain({ _id: member }) as never);
    const update = vi.spyOn(Community, "updateOne");
    expect((await request(app).put(`${base}/members/${ME}/role`).set(auth).send({ role: "admin" })).status).toBe(403);
    expect((await request(app).put(`${base}/members/${target}/role`).set(auth).send({ role: "editor" })).status).toBe(403);
    expect((await request(app).put(`${base}/permissions`).set(auth).send({
      publish: "member", managePosts: "member", editAppearance: "member",
    })).status).toBe(403);
    expect(update).not.toHaveBeenCalled();
  });

  it("restricts banner changes to appearance editors and preserves the group avatar", async () => {
    const avatarUrl = "/uploads/" + "a".repeat(32) + ".webp";
    const bannerUrl = "/uploads/" + "b".repeat(32) + ".gif";
    const c = community({ avatarUrl, accessVersion: 4 });
    vi.spyOn(Community, "findOne").mockReturnValue({ lean: () => Promise.resolve(c) } as never);
    vi.spyOn(Membership, "findOne").mockReturnValue(chain({ _id: member }) as never);
    const update = vi.spyOn(Community, "findOneAndUpdate").mockReturnValue({ lean: () => Promise.resolve(c) } as never);
    expect((await request(app).patch(base).set(auth).send({ bannerUrl })).status).toBe(403);
    expect((await request(app).patch(base).set(owner).send({ bannerUrl: "https://example.org/image" })).status).toBe(400);
    expect(update).not.toHaveBeenCalled();
    const res = await request(app).patch(base).set(owner).send({ bannerUrl });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ avatarUrl, bannerUrl });
    expect(update).toHaveBeenCalledWith({ _id: c._id, creator: OWNER, accessVersion: 4 },
      { $set: { bannerUrl } }, { runValidators: true });
  });

  it("does not allow the appearance endpoint to change the owner or assign a role", async () => {
    const res = await request(app).patch(base).set(owner).send({ creator: String(target), myRole: "owner" });
    expect(res.status).toBe(400);
  });

  it("validates ownership confirmation and updates the current owner in a single guarded write", async () => {
    const c = community({ accessVersion: 4 });
    vi.spyOn(Community, "findOne").mockReturnValue({ lean: () => Promise.resolve(c) } as never);
    vi.spyOn(Membership, "findOne").mockReturnValue(chain({ _id: member }) as never);
    vi.spyOn(Membership, "updateOne").mockResolvedValue({} as never);
    const update = vi.spyOn(Community, "updateOne").mockResolvedValue({ matchedCount: 1 } as never);
    const transfer = (confirmation: string) => request(app).post(`${base}/transfer`).set(owner)
      .send({ userId: String(target), confirmation });
    expect((await transfer("other")).status).toBe(400);
    expect(update).not.toHaveBeenCalled();
    const result = await transfer("typescript");
    expect(result.status).toBe(200);
    expect(result.body.myRole).toBe("member");
    expect(update).toHaveBeenCalledWith({ _id: c._id, creator: OWNER, accessVersion: 4 }, {
      $inc: { accessVersion: 1 },
      $set: { creator: String(target) },
      $unset: { [`managers.${member}`]: "", [`managerNotes.${OWNER}`]: "" },
    });
    update.mockResolvedValue({ matchedCount: 0 } as never);
    expect((await transfer("typescript")).status).toBe(409);
  });
});
