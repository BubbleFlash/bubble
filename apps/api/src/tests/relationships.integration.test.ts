import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import { Follow } from "../models/Follow.js";
import { Community } from "../models/Community.js";
import { Membership } from "../models/Membership.js";
import { CommunityBan, UserBlock } from "../models/InteractionBlock.js";
import { Notification } from "../models/Notification.js";
import { User } from "../models/User.js";
import { notify } from "../services/notificationService.js";
import * as realtime from "../services/realtime.js";
import { signAccessToken } from "../utils/tokens.js";

// Explicitly opt in: never use the application's configured database for integration tests.
const integration = process.env.BUBBLE_LOCAL_MONGO_TEST === "1" ? describe : describe.skip;
const port = process.env.BUBBLE_RELATIONSHIPS_TEST_MONGO_PORT ?? "27017";
integration("relationships with isolated local MongoDB", () => {
  const name = `bubble_codex_test_${randomUUID().replaceAll("-", "")}`;
  const app = createApp();
  let owner: mongoose.Types.ObjectId;
  let viewer: mongoose.Types.ObjectId;
  let third: mongoose.Types.ObjectId;
  let auth: { Authorization: string };
  let ownsDatabase = false;
  beforeAll(async () => {
    if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
      throw new Error("BUBBLE_RELATIONSHIPS_TEST_MONGO_PORT must be a valid port number");
    }
    await mongoose.connect(`mongodb://127.0.0.1:${port}/${name}`, { serverSelectionTimeoutMS: 3000, autoCreate: false, autoIndex: false });
    if ((await mongoose.connection.db!.listCollections().toArray()).length !== 0)
      throw new Error("Test database is not empty");
    ownsDatabase = true;
    await Follow.createIndexes();
    const users = await User.create([
      { username: "owner", email: "owner@example.invalid", passwordHash: "test" },
      { username: "viewer", email: "viewer@example.invalid", passwordHash: "test" },
      { username: "third", email: "third@example.invalid", passwordHash: "test" },
    ]);
    [owner, viewer, third] = users.map((u) => u._id) as [
      mongoose.Types.ObjectId,
      mongoose.Types.ObjectId,
      mongoose.Types.ObjectId,
    ];
    auth = { Authorization: `Bearer ${signAccessToken(viewer.toString())}` };
  });
  beforeEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    if (
      ownsDatabase &&
      mongoose.connection.readyState === 1 &&
      mongoose.connection.name === name &&
      /^bubble_codex_test_[a-f0-9]{32}$/.test(name)
    )
      await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it("302 filters legacy relationship text and validates pronoun forms", async () => {
    const read = () => request(app).get("/api/users/viewer")
      .set("Authorization", "Bearer " + signAccessToken(owner.toString())).expect(200);
    const write = (fields: object) => request(app).patch("/api/users/me").set(auth).send({ details: { fields, links: [] } });
    await User.updateOne({ _id: viewer }, { details: { fields: { relationship: "лор", city: "Омск" } } });
    expect((await read()).body.details.fields).toEqual({ city: "Омск" });
    await write({ relationship: "лор" }).expect(400);
    await write({ pronoun: "Она", relationship: "Женат" }).expect(400);
    await write({ pronoun: "Она", relationship: "Замужем" }).expect(200);
    expect((await read()).body.details.fields).toEqual({ pronoun: "Она", relationship: "Замужем" });
    await User.updateOne({ _id: viewer }, { $unset: { details: 1 } });
  });

  it("302 limits extra fields and removes the birth year from visitor responses", async () => {
    const write = (details: object) => request(app).patch("/api/users/me").set(auth).send({ details });
    const read = (id: mongoose.Types.ObjectId) => request(app).get("/api/users/viewer")
      .set("Authorization", "Bearer " + signAccessToken(id.toString())).expect(200);
    const field = { label: "Спорт", text: "Теннис", section: "interests" };
    const details = { fields: { city: "Казань", quotes: "Привет" }, links: [], extra: [field] };
    const birthday = { date: "2000-02-29", showYear: false };
    for (const date of ["2001-02-29", "2999-01-01", "02-29"]) {
      await write({ ...details, birthday: { ...birthday, date } }).expect(400);
    }
    await write({ ...details, extra: Array(8).fill(field) }).expect(400);
    await write({ ...details, extra: [{ ...field, label: " " }] }).expect(400);
    await write({ ...details, birthday }).expect(200);
    expect((await read(viewer)).body.details).toEqual({ ...details, birthday });
    expect((await read(owner)).body.details).toEqual({ ...details, birthday: { date: "02-29", showYear: false } });
    await write({ ...details, birthday: { ...birthday, showYear: true } }).expect(200);
    expect((await read(owner)).body.details.birthday.date).toBe(birthday.date);
    await write({ fields: {}, links: [] }).expect(200);
    expect((await read(viewer)).body.details).toEqual({ fields: {}, links: [] });
    await User.updateOne({ _id: viewer }, { $unset: { details: 1 } });
  });

  it("302 reads optional details only on profiles and replaces timed statuses independently", async () => {
    const url = "/api/users/viewer";
    const read = () => request(app).get(url).set("Authorization", "Bearer " + signAccessToken(owner.toString()));
    const write = (body: object) => request(app).patch("/api/users/me").set(auth).send(body);
    expect((await read()).body.details).toBeUndefined();
    const social = { service: "Telegram", url: "https://t.me/channel" };
    const site = { service: "site", url: "https://example.org/", label: "Мой сайт" };
    const details = { fields: { books: "Книги" }, links: [social, site] };
    const bannerUrl = "/uploads/" + "a".repeat(32) + ".webp";
    for (const link of [{ ...social, url: "https://t.me.example.org/user" }, { ...site, url: "javascript:void(0)" },
      { ...site, url: "https://user@example.com" }, { ...site, label: " " }]) {
      await write({ details: { ...details, links: [link] } }).expect(400);
    }
    await write({ status: { text: "test", minutes: 2 } }).expect(400);
    await write({ bannerUrl, details, status: { text: "🌊", minutes: 30 } }).expect(200);
    const first = (await read()).body;
    expect(first.details).toEqual(details);
    expect(first.bannerUrl).toBe(bannerUrl);
    expect(Date.parse(first.status.expiresAt)).toBeGreaterThan(Date.now() + 29 * 60_000);
    await write({ status: { text: "Новый", minutes: null }, details: { fields: {}, links: [site] } }).expect(200);
    const second = (await read()).body;
    expect(second.details).toEqual({ fields: {}, links: [site] });
    expect(second.status).toEqual({ text: "Новый", expiresAt: null });
    await write({ status: null }).expect(200);
    expect((await read()).body.status).toBeUndefined();
    await User.updateOne({ _id: viewer }, { profileStatus: { text: "Старый", expiresAt: new Date(0) } });
    expect((await read()).body.status).toBeUndefined();
    expect((await User.findById(viewer).select("+profileStatus").lean())?.profileStatus).toBeUndefined();
  });

  it("enforces the unique index and idempotent concurrent PUTs", async () => {
    const index = (await Follow.collection.indexes()).find(
      (i) => i.key.follower === 1 && i.key.following === 1,
    );
    expect(index?.unique).toBe(true);
    const replies = await Promise.all(
      Array.from({ length: 5 }, () => request(app).put("/api/users/owner/follow").set(auth)),
    );
    expect(replies.every((r) => r.status === 200)).toBe(true);
    expect(await Follow.countDocuments({ follower: viewer, following: owner })).toBe(1);
  });

  it("declines an incoming request without changing an established friendship", async () => {
    await Follow.deleteMany({ $or: [{ follower: owner, following: viewer }, { follower: viewer, following: owner }] });
    await Follow.create({ follower: owner, following: viewer });
    await notify({ user: viewer, actor: String(owner), type: "follow" });
    expect((await request(app).delete("/api/users/owner/friend-request").set(auth)).status).toBe(204);
    expect(await Follow.findOne({ follower: owner, following: viewer }).lean()).toMatchObject({ requestDeclined: true });
    expect(await Notification.exists({ user: viewer, actor: owner, type: "follow" })).toBeNull();
    expect((await request(app).get("/api/users/me/relationships?type=incoming").set(auth)).body.items).toHaveLength(0);
    const senderAuth = { Authorization: `Bearer ${signAccessToken(String(owner))}` };
    expect((await request(app).get("/api/users/viewer").set(senderAuth)).body.followedByMe).toBe(true);
    await request(app).delete("/api/users/viewer/follow").set(senderAuth);
    expect((await request(app).get("/api/users/viewer").set(senderAuth)).body.followedByMe).toBe(false);
    await Follow.create([{ follower: owner, following: viewer }, { follower: viewer, following: owner }]);
    expect((await request(app).delete("/api/users/owner/friend-request").set(auth)).status).toBe(403);
    expect(await Follow.countDocuments({ $or: [{ follower: owner, following: viewer }, { follower: viewer, following: owner }] })).toBe(2);
    await Follow.deleteMany({ $or: [{ follower: owner, following: viewer }, { follower: viewer, following: owner }] });
  });

  it("notifies the requester once on acceptance and never on decline or cancellation", async () => {
    const senderAuth = { Authorization: `Bearer ${signAccessToken(String(owner))}` };
    const accepted = { user: owner, actor: viewer, type: "follow", friendRequestAccepted: true };
    await Follow.deleteMany({ $or: [{ follower: owner, following: viewer }, { follower: viewer, following: owner }] });
    await Notification.deleteMany({ $or: [{ user: owner, actor: viewer }, { user: viewer, actor: owner }] });

    expect((await request(app).put("/api/users/viewer/follow").set(senderAuth)).status).toBe(200);
    expect((await request(app).delete("/api/users/owner/friend-request").set(auth)).status).toBe(204);
    expect(await Notification.countDocuments(accepted)).toBe(0);
    expect((await request(app).delete("/api/users/viewer/follow").set(senderAuth)).status).toBe(200);

    expect((await request(app).put("/api/users/viewer/follow").set(senderAuth)).status).toBe(200);
    expect((await request(app).delete("/api/users/viewer/follow").set(senderAuth)).status).toBe(200);
    expect(await Notification.countDocuments(accepted)).toBe(0);

    expect((await request(app).put("/api/users/viewer/follow").set(senderAuth)).status).toBe(200);
    const replies = await Promise.all(Array.from({ length: 5 }, () => request(app).put("/api/users/owner/follow").set(auth)));
    expect(replies.every((reply) => reply.status === 200)).toBe(true);
    expect(await Notification.countDocuments(accepted)).toBe(1);
    const response = await request(app).get("/api/notifications").set(senderAuth);
    expect(response.status).toBe(200);
    expect(response.body).toEqual(expect.arrayContaining([expect.objectContaining({
      type: "follow", friendRequestAccepted: true, actor: expect.objectContaining({ username: "viewer" }), read: false,
    })]));
    await Follow.deleteMany({ $or: [{ follower: owner, following: viewer }, { follower: viewer, following: owner }] });
    await Notification.deleteMany({ $or: [{ user: owner, actor: viewer }, { user: viewer, actor: owner }] });
  });

  it("keeps online people first across pages when their presence changes", async () => {
    const snapshot = vi.spyOn(realtime, "onlineUserSnapshot").mockResolvedValue([String(owner), String(third)]);
    const first = await request(app).get("/api/search/people?limit=1").set(auth);
    expect(first.status).toBe(200);
    expect([String(owner), String(third)]).toContain(first.body.items[0].id);
    snapshot.mockResolvedValue([String(viewer)]);
    const second = await request(app).get("/api/search/people").query({ limit: 1, cursor: first.body.nextCursor }).set(auth);
    const thirdPage = await request(app).get("/api/search/people").query({ limit: 1, cursor: second.body.nextCursor }).set(auth);
    expect(new Set([first.body.items[0].id, second.body.items[0].id])).toEqual(new Set([String(owner), String(third)]));
    expect(thirdPage.body.items[0].id).toBe(String(viewer));
    expect(thirdPage.body.nextCursor).toBeNull();
  });

  it("shows online friends first in the preview without presence affecting pagination", async () => {
    await Follow.insertMany([
      { follower: viewer, following: owner }, { follower: owner, following: viewer },
      { follower: third, following: owner }, { follower: owner, following: third },
    ], { ordered: false }).catch((error: { code?: number }) => { if (error.code !== 11000) throw error; });
    const presence = vi.spyOn(realtime, "onlineUsers").mockResolvedValue(new Set([String(viewer)]));
    const preview = await request(app).get("/api/users/owner/friends?limit=1&preview=1").set(auth);
    expect(preview.body).toMatchObject({ items: [{ id: String(viewer), online: true }], nextCursor: null });
    const first = await request(app).get("/api/users/owner/friends?limit=1").set(auth);
    expect(first.status).toBe(200);
    presence.mockResolvedValue(new Set([String(third)]));
    const second = await request(app).get("/api/users/owner/friends").query({ limit: 1, cursor: first.body.nextCursor }).set(auth);
    expect(second.status).toBe(200);
    expect(new Set([first.body.items[0]?.id, second.body.items[0]?.id])).toEqual(new Set([String(viewer), String(third)]));
    expect(second.body.nextCursor).toBeNull();
    await Follow.deleteMany({ $or: [{ follower: owner, following: { $in: [viewer, third] } }, { follower: third, following: owner }] });
  });

  it("counts and displays an old duplicate pair only once", async () => {
    const people = await User.create([
      { username: "duplicateowner", email: "duplicateowner@example.invalid", passwordHash: "test" },
      { username: "duplicatefriend", email: "duplicatefriend@example.invalid", passwordHash: "test" },
    ]);
    const [profile, friend] = people.map((person) => person._id) as [mongoose.Types.ObjectId, mongoose.Types.ObjectId];
    const session = { Authorization: `Bearer ${signAccessToken(String(profile))}` };
    const createdAt = new Date();
    await Follow.collection.dropIndex("follower_1_following_1");
    try {
      await Follow.collection.insertMany([
        { follower: profile, following: friend, createdAt },
        { follower: profile, following: friend, createdAt },
        { follower: friend, following: profile, createdAt },
      ]);
      const preview = await request(app).get("/api/users/duplicateowner/friends?preview=1").set(session);
      expect(preview.body.items.map((person: { id: string }) => person.id)).toEqual([String(friend)]);
      expect((await request(app).get("/api/users/duplicateowner/friends/access").set(session)).body.count).toBe(1);
      expect((await request(app).get("/api/users/me/relationships/counts").set(session)).body.friends).toBe(1);
    } finally {
      await Follow.deleteMany({ $or: [{ follower: profile }, { following: profile }] });
      await Follow.createIndexes();
    }
  });

  it("looks up avatar presence in one authenticated request", async () => {
    const presence = vi.spyOn(realtime, "onlineUsers").mockResolvedValue(new Set([String(owner)]));
    const path = "/api/profile-presence?usernames=OWNER,missing_profile";
    expect((await request(app).get(path)).status).toBe(401);
    const result = await request(app).get(path).set(auth);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ online: ["owner"] });
    expect(presence.mock.calls).toEqual([[[String(owner)]]]);
  });

  it("stores hidden events and restores them when enabled, with category-specific read state", async () => {
    const recipient = third.toString();
    const authorization = { Authorization: `Bearer ${signAccessToken(recipient)}` };
    const prefs = () => request(app).get("/api/notifications/preferences").set(authorization);
    const save = (visible: boolean) => request(app).patch("/api/notifications/preferences")
      .set(authorization).send({ type: "like", visible, sound: false });
    const list = (type?: string) => request(app).get("/api/notifications")
      .query(type ? { type } : {}).set(authorization);
    const unread = () => request(app).get("/api/notifications/unread-count").set(authorization);

    expect((await prefs()).body.like).toEqual({ visible: true, sound: true });
    expect((await save(false)).body.like).toEqual({ visible: false, sound: false });
    await notify({ user: third, actor: viewer.toString(), type: "like" });
    await notify({ user: third, actor: viewer.toString(), type: "comment" });
    expect(await Notification.countDocuments({ user: third, type: "like" })).toBe(1);
    expect((await list()).body.map((item: { type: string }) => item.type)).toEqual(["comment"]);
    expect((await unread()).body.count).toBe(1);
    expect((await save(true)).body.like).toEqual({ visible: true, sound: false });
    const likes = (await list("like")).body;
    expect(likes).toHaveLength(1);
    expect(likes[0]).toMatchObject({ type: "like", read: false });

    const read = (through: string) => request(app).post("/api/notifications/read")
      .set(authorization).send({ type: "like", through });
    const newest = new Date(Date.parse(likes[0].createdAt) + 1000);
    await Notification.updateOne({ _id: likes[0].id }, { $set: { createdAt: newest } });
    expect((await read(likes[0].createdAt)).status).toBe(204);
    expect((await unread()).body.count).toBe(2);
    expect((await read(newest.toISOString())).status).toBe(204);
    expect((await unread()).body.count).toBe(1);
  });

  it("checks privacy, friend counts, and equal-timestamp cursors on real data", async () => {
    const createdAt = new Date("2024-01-01T00:00:00.000Z");
    await User.collection.updateOne({ _id: owner }, { $unset: { friendsVisibility: "" } });
    expect((await request(app).get("/api/users/owner/friends/access").set(auth)).body).toEqual({
      canView: true,
      count: 0,
    });
    await Follow.create([
      { follower: owner, following: viewer, createdAt },
      { follower: owner, following: third, createdAt },
      { follower: third, following: owner, createdAt },
    ]);
    await User.updateOne({ _id: owner }, { friendsVisibility: "friends" });
    expect((await request(app).get("/api/users/owner/friends/access").set(auth)).body).toEqual({
      canView: true,
      count: 2,
    });
    const first = await request(app).get("/api/users/owner/friends?limit=1").set(auth);
    expect(first.status).toBe(200);
    expect(first.body.items).toHaveLength(1);
    const second = await request(app)
      .get("/api/users/owner/friends")
      .query({ limit: 1, cursor: first.body.nextCursor })
      .set(auth);
    expect(second.body.items).toHaveLength(1);
    expect(second.body.items[0].id).not.toBe(first.body.items[0].id);
    expect(second.body.nextCursor).toBeNull();
    const search = await request(app).get("/api/users/owner/friends?q=thi").set(auth);
    expect(search.body.items.map((u: { username: string }) => u.username)).toEqual(["third"]);
    await User.updateOne({ _id: third }, { banned: true });
    expect((await request(app).get("/api/users/owner/friends/access").set(auth)).body.count).toBe(
      1,
    );
    expect(
      (await request(app).get("/api/users/owner/friends").set(auth)).body.items.map(
        (u: { username: string }) => u.username,
      ),
    ).toEqual(["viewer"]);
    await User.updateOne({ _id: owner }, { friendsVisibility: "only_me" });
    expect((await request(app).get("/api/users/owner/friends/access").set(auth)).body).toEqual({
      canView: false,
    });
    await User.updateOne({ _id: owner }, { friendsVisibility: "everyone" });
    expect((await request(app).get("/api/users/owner/friends/access").set(auth)).body).toEqual({
      canView: true,
      count: 1,
    });
    await User.updateOne({ _id: owner }, { friendsVisibility: "friends" });
    await request(app).delete("/api/users/owner/follow").set(auth);
    expect((await request(app).get("/api/users/owner/friends/access").set(auth)).body).toEqual({
      canView: false,
    });
    expect((await request(app).get("/api/users/owner/friends?q=viewer").set(auth)).status).toBe(
      403,
    );
    expect(await Follow.exists({ follower: owner, following: viewer })).toBeTruthy();
  });

  it("persists each visibility choice for the signed-in account", async () => {
    for (const friendsVisibility of ["everyone", "friends", "only_me"]) {
      const res = await request(app)
        .patch("/api/users/me/friends-visibility")
        .set(auth)
        .send({ friendsVisibility });
      expect(res.status).toBe(200);
      expect((await User.findById(viewer).lean())?.friendsVisibility).toBe(friendsVisibility);
      expect(
        (await request(app).get("/api/users/viewer/friends/access").set(auth)).body,
      ).toMatchObject({ canView: true, friendsVisibility });
    }
  });

  it("sorts by when friendship became mutual and separates one-way requests", async () => {
    const entries = [
      "person",
      ...Array.from({ length: 7 }, (_, i) => `friend${i}`),
      "outbound",
      "inbound",
    ];
    const people = await User.create(
      entries.map((username) => ({
        username,
        email: `${username}@example.invalid`,
        passwordHash: "test",
      })),
    );
    const person = people[0]!;
    const forward = people
      .slice(1, 8)
      .map((u, i) => ({
        follower: person._id,
        following: u._id,
        createdAt: new Date(Date.UTC(2024, 0, 1, 0, 0, i)),
      }));
    const reverse = people
      .slice(1, 8)
      .map((u, i) => ({
        follower: u._id,
        following: person._id,
        createdAt: new Date(Date.UTC(2024, 1, 1, 0, 0, 6 - i)),
      }));
    await Follow.collection.insertMany([
      ...forward,
      ...reverse,
      { follower: person._id, following: people[8]!._id, createdAt: new Date() },
      { follower: people[9]!._id, following: person._id, createdAt: new Date() },
    ]);
    const session = { Authorization: `Bearer ${signAccessToken(person._id.toString())}` };
    expect((await request(app).get("/api/users/me/relationships/counts?q=absent&limit=1").set(session)).body).toEqual({ friends: 7, outgoing: 1, incoming: 1 });
    expect((await request(app).get("/api/users/me/relationships/counts")).status).toBe(401);
    const first = await request(app).get("/api/users/person/friends?limit=6").set(session);
    expect(first.body.items.map((u: { username: string }) => u.username)).toEqual(
      entries.slice(1, 7),
    );
    const second = await request(app)
      .get("/api/users/person/friends")
      .query({ cursor: first.body.nextCursor })
      .set(session);
    expect(second.body.items.map((u: { username: string }) => u.username)).toEqual(["friend6"]);
    for (const [type, expected] of [
      ["outgoing", "outbound"],
      ["incoming", "inbound"],
    ]) {
      const res = await request(app)
        .get("/api/users/me/relationships")
        .query({ type })
        .set(session);
      expect(res.body.items.map((u: { username: string }) => u.username)).toEqual([expected]);
      const search = await request(app)
        .get("/api/users/me/relationships")
        .query({ type, q: "absent" })
        .set(session);
      expect(search.body.items).toEqual([]);
    }
    for (const type of ["following", "followers"]) {
      const res = await request(app)
        .get("/api/users/me/relationships")
        .query({ type })
        .set(session);
      expect(res.body.items).toHaveLength(8);
    }
  });

  it("paginates identical friendship timestamps without gaps or duplicates", async () => {
    const people = await User.create(
      ["tieowner", "tiea", "tieb", "tiec"].map((username) => ({
        username,
        email: `${username}@example.invalid`,
        passwordHash: "test",
      })),
    );
    const ownerId = people[0]!._id;
    const createdAt = new Date("2024-04-01T00:00:00.000Z");
    await Follow.collection.insertMany(
      people.slice(1).flatMap((p) => [
        { follower: ownerId, following: p._id, createdAt },
        { follower: p._id, following: ownerId, createdAt },
      ]),
    );
    const session = { Authorization: `Bearer ${signAccessToken(ownerId.toString())}` };
    let cursor: string | null = null;
    const ids: string[] = [];
    do {
      const res: {
        status: number;
        body: { items: Array<{ id: string }>; nextCursor: string | null };
      } = await request(app)
        .get("/api/users/tieowner/friends")
        .query({ limit: 1, ...(cursor ? { cursor } : {}) })
        .set(session);
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(1);
      ids.push(res.body.items[0]!.id);
      cursor = res.body.nextCursor;
    } while (cursor);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
  });

  it("limits hover cards to visible mutual friends and actual community subscribers", async () => {
    const people = await User.create(
      ["cardviewer", "cardauthor", "friend", "subscriber", "stranger"].map(username =>
        ({ username, email: username + "@example.invalid", passwordHash: "test" })),
    );
    const [me, author, friend, other, stranger] = [people[0]!, people[1]!, people[2]!, people[3]!, people[4]!] as const;
    const session = { Authorization: "Bearer " + signAccessToken(String(me._id)) };
    const profile = () => request(app).get("/api/users/cardauthor/preview").set(session).expect(200);
    await request(app).get("/api/users/cardauthor/preview").expect(401);
    await Follow.insertMany([
      ...[friend, other].flatMap(p => [{ follower: me._id, following: p._id }, { follower: p._id, following: me._id }]),
      { follower: friend._id, following: author._id }, { follower: author._id, following: friend._id },
      { follower: stranger._id, following: me._id }, { follower: other._id, following: author._id },
    ]);
    const badge = { id: "sample", caption: "Кот" };
    await User.updateOne({ _id: author._id }, {
      profileAppearanceVisibility: "friends", bannerUrl: "/uploads/banner.jpg",
      profileStatus: { text: "На прогулке" }, nicknameBadge: badge,
      badges: [badge, { id: "hidden", caption: "Приватный" }], hiddenBadgeIds: ["hidden"],
    });
    const card = (await profile()).body;
    expect(card).toMatchObject({ userId: String(author._id), status: { text: "На прогулке" }, nicknameBadge: badge });
    expect(card.badges).toEqual([badge]);
    expect(card.bannerUrl).toBeUndefined();
    expect(card).toMatchObject({ handle: "cardauthor", relationship: "none", shared: { count: 1, friends: [{ username: "friend" }] } });
    expect(card.shared.friends[0]).not.toHaveProperty("email");
    await User.updateOne({ _id: author._id }, { friendsVisibility: "friends" });
    expect((await profile()).body.shared).toBeUndefined();
    await Follow.create({ follower: author._id, following: me._id });
    expect((await profile()).body.relationship).toBe("incoming");
    await Follow.create({ follower: me._id, following: author._id });
    expect((await profile()).body).toMatchObject({ relationship: "friends", bannerUrl: "/uploads/banner.jpg", shared: { count: 1 } });
    await User.updateOne({ _id: author._id }, { "profileStatus.expiresAt": new Date(0) });
    expect((await profile()).body.status).toBeUndefined();
    await User.updateOne({ _id: author._id }, { friendsVisibility: "only_me" });
    expect((await profile()).body.shared).toBeUndefined();
    await UserBlock.create({ _id: author._id + ":" + me._id, blocker: author._id, blocked: me._id });
    expect((await profile()).body.relationship).toBeUndefined();

    const group = await Community.create({ name: "Паблик", slug: "club", creator: friend._id });
    const member = await Membership.create({ community: group._id, user: other._id });
    await Membership.create({ community: group._id, user: stranger._id });
    const preview = () => request(app).get("/api/communities/club/preview").set(session).expect(200);
    expect((await preview()).body).toMatchObject({ handle: "club", joinedByMe: false, shared: { count: 2 } });
    await request(app).post("/api/communities/club/join").set(session).expect(204);
    expect((await preview()).body).toMatchObject({ joinedByMe: true, canLeave: true, shared: { count: 2 } });
    const creator = { Authorization: "Bearer " + signAccessToken(String(friend._id)) };
    const own = await request(app).get("/api/communities/club/preview").set(creator).expect(200);
    expect(own.body).toMatchObject({ joinedByMe: true, canLeave: false });
    await request(app).delete("/api/communities/club/join").set(session).expect(204);
    expect((await preview()).body).toMatchObject({ joinedByMe: false, canLeave: false });
    await CommunityBan.create({ _id: group._id + ":" + stranger._id, community: group._id, user: stranger._id, actor: friend._id });
    const banned = await request(app).get("/api/communities/club/preview")
      .set({ Authorization: "Bearer " + signAccessToken(String(stranger._id)) }).expect(200);
    expect(banned.body.joinedByMe).toBeUndefined();
    expect(banned.body.shared).toBeUndefined();
    await Community.updateOne({ _id: group._id }, { hiddenTeam: [friend._id], departingMemberships: [member._id] });
    expect((await preview()).body.shared).toBeUndefined();
  });
});
