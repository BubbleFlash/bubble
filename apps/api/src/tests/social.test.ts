import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { paginationSchema, updateProfileSchema } from "@commune/shared";
import { createApp } from "../app.js";
import { Notification } from "../models/Notification.js";
import { User } from "../models/User.js";
import { toAccountUser, toProfileDTO } from "../utils/serializers.js";
import { Types } from "mongoose";
import { signAccessToken } from "../utils/tokens.js";

const app = createApp();

describe("social routes require auth", () => {
  const protectedRoutes: Array<[string, string]> = [
    ["get", "/api/users/someone"],
    ["get", "/api/users/someone/posts"],
    ["post", "/api/users/someone/follow"],
    ["patch", "/api/users/me"],
    ["patch", "/api/users/me/appearance"],
    ["get", "/api/notifications"],
    ["get", "/api/notifications/unread-count"],
    ["post", "/api/notifications/read"],
    ["get", "/api/notifications/preferences"],
    ["patch", "/api/notifications/preferences"],
  ];

  it.each(protectedRoutes)("%s %s returns 401 without a token", async (method, path) => {
    const res = await (request(app) as unknown as Record<string, (p: string) => request.Test>)[
      method
    ]!(path);
    expect(res.status).toBe(401);
  });
});

describe("profile validation", () => {
  const token = signAccessToken("507f1f77bcf86cd799439011");

  it("rejects a bio longer than 160 characters", async () => {
    const res = await request(app)
      .patch("/api/users/me")
      .set("Authorization", `Bearer ${token}`)
      .send({ bio: "x".repeat(161) });
    expect(res.status).toBe(400);
  });

  it("updates the display name while keeping the registered ID", async () => {
    const user = { _id: new Types.ObjectId("507f1f77bcf86cd799439011"), username: "alice",
      displayName: "Алиса ✨", createdAt: new Date() };
    vi.spyOn(User, "findById").mockReturnValue({ select: () => ({ lean: async () => user }) } as never);
    const update = vi.spyOn(User, "findByIdAndUpdate").mockReturnValue({ lean: async () => user } as never);
    try {
      const res = await request(app).patch("/api/users/me").set("Authorization", `Bearer ${token}`)
        .send({ displayName: "  Алиса ✨  ", username: "new_id" });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ username: "alice", displayName: "Алиса ✨" });
      expect(update).toHaveBeenCalledWith(user._id.toString(), { displayName: "Алиса ✨" },
        { new: true, runValidators: true });
    } finally { vi.restoreAllMocks(); }
  });

  it.each([" ", "foo\nbar", "x".repeat(41)])("rejects an invalid display name", async (displayName) => {
    const res = await request(app).patch("/api/users/me").set("Authorization", `Bearer ${token}`).send({ displayName });
    expect(res.status).toBe(400);
  });

  it("rejects an unknown feed type", async () => {
    const res = await request(app)
      .get("/api/posts?feed=everything")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(400);
  });
});

describe("shared schemas", () => {
  it("defaults the feed to 'all'", () => {
    expect(paginationSchema.parse({}).feed).toBe("all");
  });

  it("accepts the following feed", () => {
    expect(paginationSchema.parse({ feed: "following" }).feed).toBe("following");
  });

  it("trims and accepts a valid bio", () => {
    expect(updateProfileSchema.parse({ bio: "  hello  " }).bio).toBe("hello");
  });
});

describe("account appearance", () => {
  const id = new Types.ObjectId();
  const auth = { Authorization: `Bearer ${signAccessToken(id.toString())}` };
  const frame = { effect: "pulse" as const, color: "#e91e63", intensity: 3 };

  it.each([
    {},
    { appearance: {} },
    { appearance: { primaryColor: "red" } },
    { appearance: { backgroundUrl: "https://example.test/image.png" } },
    { avatarFrame: { ...frame, intensity: 6 } },
    { avatarFrame: { ...frame, placement: { scale: 99, x: 0, y: 0 } } },
    { avatarFrame: { ...frame, placement: { scale: 151, x: 0, y: 0 } } },
    { avatarFrame: { ...frame, placement: { scale: 125, x: -11, y: 0 } } },
    { avatarFrame: { ...frame, placement: { scale: 125, x: 0, y: 11 } } },
    { avatarFrame: { ...frame, placement: { scale: 125, x: 0.1, y: 0 } } },
    { hideProfileFonts: "false" },
  ])("rejects invalid appearance input", async (body) => {
    const res = await request(app).patch("/api/users/me/appearance").set(auth).send(body);
    expect(res.status).toBe(400);
  });

  it("changes only the supplied appearance fields on the signed-in account", async () => {
    const update = vi.spyOn(User, "findByIdAndUpdate").mockImplementationOnce((() => ({
      select: () => ({ lean: async () => ({ _id: id }) }),
    })) as never);
    try {
      const res = await request(app).patch("/api/users/me/appearance").set(auth).send({
        appearance: { primaryColor: "#71368A" }, avatarFrame: null,
      });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ appearance: { primaryColor: "#71368a" }, avatarFrame: null });
      expect(update).toHaveBeenCalledWith(
        id.toString(),
        { $set: { "appearance.primaryColor": "#71368a", avatarFrame: null } },
        { returnDocument: "before", runValidators: true },
      );
    } finally {
      update.mockRestore();
    }
  });

  it("saves the sharing preference independently of the theme", async () => {
    const update = vi.spyOn(User, "findByIdAndUpdate").mockImplementationOnce((() => ({
      select: () => ({ lean: async () => ({ _id: id }) }),
    })) as never);
    try {
      const res = await request(app).patch("/api/users/me/appearance").set(auth).send({ profileAppearanceVisibility: "friends" });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ profileAppearanceVisibility: "friends" });
      expect(update).toHaveBeenCalledWith(id.toString(), { $set: { profileAppearanceVisibility: "friends" } },
        { returnDocument: "before", runValidators: true });
    } finally {
      update.mockRestore();
    }
  });

  it("returns the saved font to the owner", () => {
    const user = { _id: id, username: "alice", createdAt: new Date(), appearance: { font: "georgia" } };
    expect(toAccountUser(user).appearance?.font).toBe("georgia");
    expect(toProfileDTO(user, { followerCount: 0, followingCount: 0 }, false, false))
      .not.toHaveProperty("appearance");
  });

  it.each([true, false])("saves the private profile font preference (%s)", async (hideProfileFonts) => {
    const update = vi.spyOn(User, "findByIdAndUpdate").mockImplementationOnce((() => ({
      select: () => ({ lean: async () => ({ _id: id }) }),
    })) as never);
    try {
      const res = await request(app).patch("/api/users/me/appearance").set(auth).send({ hideProfileFonts });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ hideProfileFonts });
      expect(update).toHaveBeenCalledWith(id.toString(), { $set: { hideProfileFonts } },
        { returnDocument: "before", runValidators: true });

      const user = { _id: id, username: "alice", createdAt: new Date(), hideProfileFonts };
      expect(toAccountUser(user).hideProfileFonts).toBe(hideProfileFonts);
      expect(toProfileDTO(user, { followerCount: 0, followingCount: 0 }, false, false))
        .not.toHaveProperty("hideProfileFonts");
    } finally {
      update.mockRestore();
    }
  });

  it.each([
    [false, false, false], [true, false, false], [false, true, false], [true, true, true],
  ])("shares a friends-only theme only on mutual follows (%s, %s)", (following, followedBy, visible) => {
    const user = { _id: id, username: "alice", createdAt: new Date(),
      appearance: { font: "georgia" }, profileAppearanceVisibility: "friends" as const, bannerUrl: "/uploads/banner.webp",
      shareProfileAppearance: false,
    };
    const profile = toProfileDTO(user, { followerCount: 0, followingCount: 0 }, following, followedBy);
    expect(profile.profileAppearance?.font).toBe(visible ? "georgia" : undefined);
    expect(profile.bannerUrl).toBe(visible ? user.bannerUrl : undefined);
    expect(toProfileDTO(user, { followerCount: 0, followingCount: 0 }, false, false, true).bannerUrl).toBe(user.bannerUrl);
  });

  it("shares saved profile appearance unless it is hidden", () => {
    const user = {
      _id: id, username: "alice", createdAt: new Date(), avatarFrame: frame,
      appearance: { primaryColor: "#71368a", backgroundUrl: `/uploads/${"a".repeat(32)}.webp` },
    };
    expect(toAccountUser(user).appearance).toEqual(user.appearance);
    const profile = toProfileDTO(user, { followerCount: 0, followingCount: 0 }, false, false);
    expect(profile.avatarFrame).toEqual(frame);
    expect(profile.profileAppearance).toEqual(user.appearance);
    expect(profile).not.toHaveProperty("appearance");
    const hidden = { ...user, shareProfileAppearance: false };
    expect(toAccountUser(hidden).profileAppearanceVisibility).toBe("only_me");
    const hiddenProfile = toProfileDTO(hidden, { followerCount: 0, followingCount: 0 }, false, false);
    expect(hiddenProfile.profileAppearance).toBeUndefined();
    expect(hiddenProfile.avatarFrame).toBeUndefined();
    const standard = { ...user, appearance: { primaryColor: null, font: null } };
    expect(toProfileDTO(standard, { followerCount: 0, followingCount: 0 }, false, false).profileAppearance).toBeUndefined();
  });
});

describe("reading specific notifications", () => {
  const user = "507f1f77bcf86cd799439011";
  const authorization = { Authorization: `Bearer ${signAccessToken(user)}` };
  const id = "507f1f77bcf86cd799439012";
  const createdAt = "2026-10-31T09:00:00.000Z";

  it("updates only the signed-in recipient's selected event version", async () => {
    const update = vi.spyOn(Notification, "updateMany").mockResolvedValue({ modifiedCount: 1 } as never);
    try {
      const res = await request(app).post("/api/notifications/read").set(authorization)
        .send({ items: [{ id, createdAt }] });
      expect(res.status).toBe(204);
      expect(update).toHaveBeenCalledWith({
        user,
        read: false,
        type: { $in: ["follow", "like", "comment", "repost"] },
        $or: [{ _id: id, createdAt: new Date(createdAt) }],
      }, { $set: { read: true } });
    } finally {
      update.mockRestore();
    }
  });

  it("rejects an empty selection and invalid versions", async () => {
    for (const items of [[], [{ id, createdAt: "yesterday" }], [{ id: "not-an-id", createdAt }]]) {
      const res = await request(app).post("/api/notifications/read").set(authorization).send({ items });
      expect(res.status).toBe(400);
    }
  });

  it("marks all categories through the server request time", async () => {
    const update = vi.spyOn(Notification, "updateMany").mockResolvedValue({ modifiedCount: 0 } as never);
    const before = Date.now();
    try {
      const res = await request(app).post("/api/notifications/read").set(authorization).send({ all: true });
      expect(res.status).toBe(204);
      const filter = update.mock.calls[0]![0] as { user: string; read: boolean; createdAt: { $lte: Date }; type?: unknown };
      expect(filter.user).toBe(user);
      expect(filter.read).toBe(false);
      expect(filter.type).toBeUndefined();
      expect(filter.createdAt.$lte.getTime()).toBeGreaterThanOrEqual(before);
      expect(filter.createdAt.$lte.getTime()).toBeLessThanOrEqual(Date.now());
    } finally { update.mockRestore(); }
  });
});

describe("notification pagination", () => {
  const user = "507f1f77bcf86cd799439011";
  const authorization = { Authorization: `Bearer ${signAccessToken(user)}` };
  const createdAt = new Date("2026-10-31T09:00:00.000Z");
  const id = "507f1f77bcf86cd799439012";
  const cursor = `${createdAt.toISOString()}|${id}`;

  it("walks notifications with the same timestamp using their IDs", async () => {
    const row = { _id: id, actor: { _id: user, username: "friend" }, type: "follow", createdAt, read: false };
    const older = { ...row, _id: user };
    const sort = vi.fn().mockReturnThis();
    const limit = vi.fn().mockReturnThis();
    const populate = vi.fn().mockReturnThis();
    const lean = vi.fn().mockResolvedValueOnce([row, older]).mockResolvedValueOnce([older]);
    const find = vi.spyOn(Notification, "find").mockReturnValue({ sort, limit, populate, lean } as never);
    try {
      const first = await request(app).get("/api/notifications").query({ limit: 1, type: "follow" }).set(authorization);
      expect(first.status).toBe(200);
      expect(first.body.items.map((item: { id: string }) => item.id)).toEqual([id]);
      expect(first.body.nextCursor).toBe(cursor);
      const second = await request(app).get("/api/notifications")
        .query({ limit: 1, type: "follow", cursor: first.body.nextCursor }).set(authorization);
      expect(second.status).toBe(200);
      expect(second.body.items.map((item: { id: string }) => item.id)).toEqual([user]);
      expect(second.body.nextCursor).toBeNull();
      expect(sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
      expect(limit).toHaveBeenCalledWith(2);
      expect(find).toHaveBeenLastCalledWith({
        user,
        type: { $in: ["follow"] },
        $or: [{ createdAt: { $lt: createdAt } }, { createdAt, _id: { $lt: id } }],
      });
    } finally {
      find.mockRestore();
    }
  });

  it("rejects malformed cursors", async () => {
    const res = await request(app).get("/api/notifications").query({ cursor: "yesterday" }).set(authorization);
    expect(res.status).toBe(400);
  });
});
