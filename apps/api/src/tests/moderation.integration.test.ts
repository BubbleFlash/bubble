import sharp from "sharp";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({ deleteObject: vi.fn(), getObject: vi.fn(), uploadObject: vi.fn() }));
vi.mock("../services/storageService.js", () => storage);

import { createApp } from "../app.js";
import { User } from "../models/User.js";
import { GameCatalog } from "../models/GameCatalog.js";
import { Post } from "../models/Post.js";
import { Community } from "../models/Community.js";
import { FrameReport } from "../models/FrameReport.js";
import { Report } from "../models/Report.js";
import { CommentReport } from "../models/CommentReport.js";
import { Comment } from "../models/Comment.js";
import { Wallpaper, WallpaperReport } from "../models/Wallpaper.js";
import { signAccessToken } from "../utils/tokens.js";
import { SITE_TEAM_DEFAULT_NOTE, SITE_TEAM_DEFAULT_ORDER, SITE_TEAM_DEFAULT_TITLES } from "@commune/shared";

const port = process.env.BUBBLE_MODERATION_TEST_MONGO_PORT;
const integration = port && /^\d{1,5}$/.test(port) ? describe : describe.skip;

integration("moderation on isolated MongoDB", () => {
  const dbName = "bubble_moderation_test_" + randomUUID().replaceAll("-", "");
  const app = request(createApp());
  const ids = { admin: new mongoose.Types.ObjectId(), moderator: new mongoose.Types.ObjectId(), user: new mongoose.Types.ObjectId(), reporter: new mongoose.Types.ObjectId(), junior: new mongoose.Types.ObjectId() };
  const auth = (name: keyof typeof ids, version = 0) => ({ Authorization: "Bearer " + signAccessToken(String(ids[name]), version) });
  const post = (name: keyof typeof ids, path: string, body: object) => app.post("/api" + path).set(auth(name)).send(body);
  let ownsDatabase = false;

  beforeAll(async () => {
    await mongoose.connect("mongodb://127.0.0.1:" + port + "/" + dbName, {
      serverSelectionTimeoutMS: 3000,
      autoCreate: false,
      autoIndex: false,
    });
    if ((await mongoose.connection.db!.listCollections().toArray()).length) throw new Error("Expected a new test database");
    ownsDatabase = true;
    await Promise.all([User, Post, FrameReport, Report, CommentReport, Wallpaper, WallpaperReport].map((model) => model.createIndexes()));
    await User.create(Object.entries(ids).map(([username, _id]) => ({ _id, username, email: username + "@example.invalid", passwordHash: "test", role: username === "admin" || username === "moderator" ? username : "user" })));
  }, 60_000);
  beforeEach(() => {
    vi.restoreAllMocks();
    storage.deleteObject.mockReset().mockResolvedValue(undefined);
  });
  afterAll(async () => {
    if (ownsDatabase && mongoose.connection.readyState === 1 && mongoose.connection.name === dbName) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it("binds a frame to one profile and moderates only the reported version", async () => {
    const path = "/api/users/me/appearance";
    const frame = { effect: "none", intensity: 3, color: "#1177cc", placement: { scale: 125, x: 2, y: -3 } };
    const pixels = Buffer.alloc(32 * 32 * 4);
    pixels.fill(255, 0, 32 * 4);
    const png = await sharp(pixels, { raw: { width: 32, height: 32, channels: 4 } }).png().toBuffer();
    const upload = (bytes: Buffer) => app.patch(path + "/frame").set(auth("user"))
      .field("settings", JSON.stringify({ avatarFrame: frame })).attach("file", bytes, "frame.png");
    await upload(Buffer.from("not a png")).expect(400);
    await upload(Buffer.alloc(5 * 1024 * 1024 + 1)).expect(400);
    const first = (await upload(png).expect(200)).body.avatarFrame;
    expect(first.imageId).toMatch(/^[a-f0-9]{32}$/);
    const change = (who: keyof typeof ids, avatarFrame: unknown) => app.patch(path).set(auth(who)).send({ avatarFrame });
    await change("reporter", first).expect(409);
    await change("user", { ...first, imageId: "https://example.invalid/a" }).expect(400);
    expect(first.placement).toEqual(frame.placement);
    expect((await app.get("/api/users/user").set(auth("reporter"))).body.avatarFrame).toEqual(first);
    const adjusted = { ...first, effect: "glow", placement: { scale: 150, x: -10, y: 10 } };
    await change("user", adjusted).expect(200);
    const avatarUrl = "/uploads/" + "b".repeat(32) + ".png";
    await app.patch("/api/users/me").set(auth("user")).send({ avatarUrl }).expect(200);
    expect((await app.get("/api/users/user").set(auth("reporter"))).body).toMatchObject({
      avatarUrl, avatarFrame: adjusted,
    });
    const report = async (imageId: string) => {
      const url = "/avatar-frames/" + imageId + "/report";
      await post("user", url, { reason: "spam" }).expect(400);
      await post("reporter", url, { reason: "spam" }).expect(201);
      await post("reporter", url, { reason: "spam" }).expect(409);
      const queue = await app.get("/api/moderation/reports?kind=all").set(auth("moderator")).expect(200);
      const item = queue.body.items.find((row: { imageId?: string }) => row.imageId === imageId);
      expect(item).toMatchObject({ kind: "frame", current: true, author: { username: "user" } });
      return "/moderation/reports/frame/" + item._id;
    };
    const remove = { status: "remove", reason: "Спам" };
    const old = await report(first.imageId);
    const next = (await upload(png).expect(200)).body.avatarFrame;
    await post("moderator", old, remove).expect(409);
    await post("moderator", old, { status: "dismissed", reason: "Заменена" }).expect(204);
    const current = await report(next.imageId);
    await post("admin", "/avatar-frames/" + next.imageId + "/report", { reason: "spam" }).expect(201);
    const url = "/api/avatar-frames/" + next.imageId;
    storage.getObject.mockResolvedValueOnce({ Body: { transformToByteArray: async () => png } });
    const response = await app.get(url).expect(200);
    await app.get(url).set("If-None-Match", response.headers.etag!).expect(304);
    await post("reporter", current, remove).expect(403);
    const responses = await Promise.all([post("moderator", current, remove), post("admin", current, remove)]);
    expect(responses.map(r => r.status).sort()).toEqual([204, 409]);
    const closed = await FrameReport.find({ imageId: next.imageId, status: "resolved" }).lean();
    expect(new Set(closed.map(r => String(r.moderationEvents?.[0]?._id))).size).toBe(2);
    await app.get(url).set("If-None-Match", response.headers.etag!).expect(404);
    await change("user", next).expect(409);
    const profile = (await app.get("/api/users/me").set(auth("user"))).body;
    expect(profile.avatarUrl).toBe(avatarUrl);
    expect(profile.avatarFrame).toBeUndefined();
    expect(storage.deleteObject).toHaveBeenCalledWith("avatar-frames/" + next.imageId + ".webp");
    await User.updateOne({ _id: ids.user }, { $set: { avatarUrl: null } });
  });

  it("limits badge management to staff and keeps private choices out of other profiles", async () => {
    const junior = await User.create({ username: "badge_junior", role: "juniorModerator", email: "badge@example.invalid", passwordHash: "test" });
    const juniorAuth = { Authorization: "Bearer " + signAccessToken(String(junior._id), 0) };
    const catalog = "/api/moderation/badges";
    const path = "/api/moderation/users/" + ids.reporter + "/badges";
    for (const headers of [juniorAuth, auth("user")]) {
      await app.get(catalog).set(headers).expect(403);
      await app.post(catalog).set(headers).expect(403);
      await app.delete(catalog + "/" + ids.user).set(headers).expect(403);
      await app.get(path).set(headers).expect(403);
      await app.put(path + "/" + ids.user).set(headers).expect(403);
      await app.delete(path + "/" + ids.user).set(headers).expect(403);
    }
    await User.deleteOne({ _id: junior._id });
    await app.post(catalog).set(auth("admin")).field("caption", "Test").attach("file", Buffer.from("invalid"), "bad.png").expect(400);
    const png = await sharp({ create: { width: 20, height: 10, channels: 4, background: "red" } }).png().toBuffer();
    const { body: badge } = await app.post(catalog).set(auth("moderator")).field("caption", "Участник").attach("file", png, "badge.png").expect(201);
    await app.get("/api/badges/" + badge.id + "/icon").expect("Content-Type", /webp/).expect(200);
    expect((await app.get(catalog).set(auth("admin"))).body.items).toContainEqual(badge);
    const settings = { nickname: badge.id, hidden: [badge.id] };
    const save = (badgeSettings: object) => app.patch("/api/users/me").set(auth("reporter")).send({ badgeSettings });
    await save(settings).expect(400);
    await Promise.all([auth("admin"), auth("moderator")].map(headers => app.put(path + "/" + badge.id).set(headers).expect(204)));
    await app.get(path).set(auth("moderator")).expect(200, [badge]);
    const profile = (who: keyof typeof ids) => app.get("/api/users/reporter").set(auth(who));
    expect((await profile("user")).body.badges).toEqual([badge]);
    await save(settings).expect(200);
    expect((await profile("reporter")).body).toMatchObject({ badges: [badge], hiddenBadgeIds: [badge.id] });
    const other = (await profile("user")).body;
    expect(other).toMatchObject({ badges: [], nicknameBadge: badge });
    expect(other.hiddenBadgeIds).toBeUndefined();
    await save({ nickname: null, hidden: [] }).expect(200);
    expect((await profile("user")).body.nicknameBadge).toBeUndefined();
    await save(settings).expect(200);
    await app.delete(path + "/" + badge.id).set(auth("moderator")).expect(204);
    await app.get(path).set(auth("admin")).expect(200, []);
    expect((await profile("reporter")).body).toMatchObject({ badges: [], hiddenBadgeIds: [] });
    expect((await profile("user")).body.nicknameBadge).toBeUndefined();
    await save(settings).expect(400);

    await app.put(path + "/" + badge.id).set(auth("moderator")).expect(204);
    await save(settings).expect(200);
    const secondPath = "/api/moderation/users/" + ids.user + "/badges";
    const [grant, deletion] = await Promise.all([
      app.put(secondPath + "/" + badge.id).set(auth("admin")),
      app.delete(catalog + "/" + badge.id).set(auth("moderator")),
    ]);
    expect([204, 404]).toContain(grant.status);
    expect(deletion.status).toBe(204);
    await app.get(path).set(auth("admin")).expect(200, []);
    await app.get(secondPath).set(auth("admin")).expect(200, []);
    await app.get("/api/badges/" + badge.id + "/icon").expect(404);
    await app.put(path + "/" + badge.id).set(auth("admin")).expect(404);
    expect((await profile("reporter")).body.nicknameBadge).toBeUndefined();
    await app.delete(catalog + "/" + badge.id).set(auth("admin")).expect(204);
  });

  it("rejects duplicate group addresses and lets admins repair a legacy collision by internal ID", async () => {
    const slug = "legacy_collision";
    const [original, duplicate] = await Community.create([
      { slug, name: "Original group", creator: ids.user },
      { slug, name: "Duplicate group", creator: ids.reporter },
    ]);
    expect((await post("moderator", "/communities", { slug: slug.toUpperCase(), name: "New group" })).status).toBe(409);

    const collisions = await app.get("/api/admin/communities").query({ q: slug }).set(auth("admin"));
    expect(collisions.status).toBe(200);
    expect(collisions.body.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: String(original!._id), owner: expect.objectContaining({ id: String(ids.user) }) }),
      expect.objectContaining({ id: String(duplicate!._id), owner: expect.objectContaining({ id: String(ids.reporter) }) }),
    ]));
    const path = `/api/admin/communities/${duplicate!._id}/slug`;
    const update = { previous: slug, slug: "repaired_group" };
    expect((await app.patch(path).set(auth("moderator")).send(update)).status).toBe(403);
    expect((await app.patch(path).set(auth("admin")).send(update)).body).toEqual({ slug: update.slug });
    expect((await app.patch(path).set(auth("admin")).send(update)).status).toBe(409);
    expect((await app.get(`/api/communities/${slug}`).set(auth("user"))).body.id).toBe(String(original!._id));
    expect((await app.get(`/api/communities/${update.slug}`).set(auth("reporter"))).body).toMatchObject({
      id: String(duplicate!._id), myRole: "owner",
    });

    const claim = { slug: "simultaneous_claim", name: "Simultaneous group" };
    const results = await Promise.all([post("moderator", "/communities", claim), post("user", "/communities", claim)]);
    expect(results.map(({ status }) => status).sort()).toEqual([201, 409]);
  });

  it("creates more groups regardless of site role or legacy Plus status", async () => {
    const accounts = [
      { name: "free", role: "user", count: 5, plusUntil: null },
      { name: "plus", role: "user", count: 20, plusUntil: new Date(Date.now() + 86_400_000) },
      { name: "junior", role: "juniorModerator", count: 21, plusUntil: null },
      { name: "moderator", role: "moderator", count: 21, plusUntil: null },
      { name: "admin", role: "admin", count: 21, plusUntil: null },
    ] as const;

    for (const { name, role, count, plusUntil } of accounts) {
      const username = `group_limit_${name}`;
      const user = await User.create({ username, email: `${username}@example.invalid`, passwordHash: "test", role, plusUntil });
      try {
        await Community.insertMany(Array.from({ length: count }, (_, index) => ({
          slug: `${name}_group_${index}`,
          name: `Group ${index}`,
          creator: user._id,
          memberCount: 1,
        })));
        const headers = { Authorization: `Bearer ${signAccessToken(String(user._id))}` };
        const slug = `${name}_extra_group`;
        const created = await app.post("/api/communities").set(headers).send({ slug, name: "Extra group" });
        expect(created.status).toBe(201);
        expect(created.body).toMatchObject({ slug, myRole: "owner", memberCount: 1 });
        expect(await Community.countDocuments({ creator: user._id })).toBe(count + 1);
        const opened = await app.get(`/api/communities/${slug}`).set(headers);
        expect(opened.status).toBe(200);
        expect(opened.body).toMatchObject({ id: created.body.id, myRole: "owner" });
      } finally {
        await Community.deleteMany({ creator: user._id });
        await User.deleteOne({ _id: user._id });
      }
    }
  });

  it("changes a public username by internal ID and rejects an occupied name regardless of case", async () => {
    const target = await User.create({ username: "original_name", email: "rename@example.invalid", passwordHash: "test" });
    const path = `/api/admin/users/${target._id}/username`;
    const rename = { previous: target.username, username: "repaired_user" };
    expect((await app.patch(path).set(auth("moderator")).send(rename)).status).toBe(403);
    expect((await app.patch(path).set(auth("admin")).send({ ...rename, username: "USER" })).status).toBe(409);
    expect((await app.patch(path).set(auth("admin")).send(rename)).body).toEqual({ username: rename.username });
    expect(await User.findById(target._id).select("+registrationUsernameProtected").lean()).toMatchObject({
      username: rename.username, registrationUsernameProtected: true, sessionVersion: 0,
    });
    expect((await app.get(`/api/users/${target.username}`).set(auth("admin"))).status).toBe(404);
    expect((await app.get(`/api/users/${rename.username}`).set(auth("admin"))).body).toMatchObject({ id: String(target._id) });
  });

  it("publishes game links for guests and restricts additions to staff", async () => {
    const path = "/moderation/games";
    const game = { name: "Новая игра", url: "https://games.example.test/play" };
    const initial = await app.get("/api/games");
    expect(initial.status).toBe(200);
    expect(initial.body.items.map((item: { url: string }) => item.url)).toEqual([
      "https://ghosty-web.com.ru/",
      "https://neucorochen.github.io/bubbletianbubblegame/",
    ]);
    expect((await app.post("/api" + path).send(game)).status).toBe(401);
    expect((await post("user", path, game)).status).toBe(403);
    expect((await post("moderator", path, { ...game, url: "javascript:alert(1)" })).status).toBe(400);
    expect((await post("moderator", path, { ...game, logoUrl: "http://games.example.test/logo.png" })).status).toBe(400);
    expect((await post("admin", path, { ...game, url: "https://ghosty-web.com.ru" })).status).toBe(409);

    const other = { name: "Игра с логотипом", url: "https://games.example.test/other", logoUrl: "https://games.example.test/logo.png" };
    const results = await Promise.all([
      post("moderator", path, game),
      post("admin", path, other),
      post("admin", path, game),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([201, 201, 409]);

    const saved = await app.get("/api/games");
    expect(saved.body.items.slice(2)).toHaveLength(2);
    expect(saved.body.items.slice(2)).toEqual(expect.arrayContaining([
      expect.objectContaining({ ...game, logoUrl: null }),
      expect.objectContaining(other),
    ]));
  });

  it("edits and deletes starter and legacy games and keeps uploaded logos referenced", async () => {
    const legacy = { name: "Старая игра", url: "https://games.example.test/legacy" };
    await GameCatalog.replaceOne({ _id: "games" }, { _id: "games", items: [legacy] }, { upsert: true });
    const initial = (await app.get("/api/games")).body.items;
    const starter = initial[0];
    const old = initial[2];
    expect(old).toMatchObject({ ...legacy, id: expect.any(String) });
    const base = "/api/moderation/games/";
    const newName = { name: "Гости обновлены", url: starter.url };
    expect((await app.patch(base + starter.id).set(auth("user")).send(newName)).status).toBe(403);
    expect((await app.delete(base + old.id).set(auth("user"))).status).toBe(403);
    const retained = await app.patch(base + starter.id).set(auth("moderator")).send(newName);
    expect(retained.body).toMatchObject({ ...newName, id: starter.id, logoUrl: starter.logoUrl });
    expect((await app.patch(base + old.id).set(auth("admin")).send({ ...legacy, url: starter.url })).status).toBe(409);

    const image = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
    storage.uploadObject.mockResolvedValueOnce(undefined);
    const upload = await app.post("/api/uploads").set(auth("admin")).attach("file", image, "logo.gif");
    expect(upload.status).toBe(201);
    const logo: string = upload.body.url;
    expect(storage.uploadObject).toHaveBeenCalledWith(logo.slice(1), image, "image/gif");
    const updated = await app.patch(base + old.id).set(auth("admin")).send({ ...legacy, logoUrl: logo });
    expect(updated.body).toMatchObject({ id: old.id, logoUrl: logo });
    const { deleteUploadIfUnused } = await import("../services/uploadService.js");
    await deleteUploadIfUnused(logo);
    expect(storage.deleteObject).not.toHaveBeenCalled();

    expect((await app.delete(base + starter.id).set(auth("moderator"))).status).toBe(204);
    expect((await app.delete(base + starter.id).set(auth("moderator"))).status).toBe(404);
    const publicGames = (await app.get("/api/games")).body.items;
    expect(publicGames.map(({ id }: { id: string }) => id)).toEqual([initial[1].id, old.id]);
    expect(publicGames[1].logoUrl).toBe(logo);
  });

  it("publishes catalog help and lets both staff roles edit it without overwriting games", async () => {
    await GameCatalog.deleteOne({ _id: "games" });
    const path = "/api/moderation/games/help";
    const initial = (await app.get("/api/games")).body;
    expect(initial.helpText).toContain("каждая игра проходит модерацию");
    const helpText = "Сначала напишите модераторам.\n\nСсылка и название обязательны.";
    expect((await app.put(path).send({ helpText })).status).toBe(401);
    expect((await app.put(path).set(auth("user")).send({ helpText })).status).toBe(403);
    expect((await app.put(path).set(auth("moderator")).send({ helpText: " " })).status).toBe(400);
    expect((await app.put(path).set(auth("admin")).send({ helpText: "а".repeat(5001) })).status).toBe(400);
    const [updated, game] = await Promise.all([
      app.put(path).set(auth("moderator")).send({ helpText }),
      post("admin", "/moderation/games", { name: "Новая игра", url: "https://games.example.test/help-race" }),
    ]);
    expect(updated.status).toBe(200);
    expect(game.status).toBe(201);
    const saved = (await app.get("/api/games")).body;
    expect(saved.helpText).toBe(helpText);
    expect(saved.items).toEqual([...initial.items, game.body]);
    expect((await app.put(path).set(auth("admin")).send({ helpText: "Текст администратора" })).status).toBe(200);
    expect((await app.get("/api/games")).body).toEqual({ items: saved.items, helpText: "Текст администратора" });
  });

  it("enforces roles, warnings, timed restrictions and old sessions", async () => {
    expect((await app.get("/api/moderation/users").set(auth("user"))).status).toBe(403);
    expect((await app.get("/api/admin/errors").set(auth("moderator"))).status).toBe(403);
    expect((await app.patch("/api/moderation/users/" + ids.user + "/role").set(auth("moderator")).send({ role: "moderator", reason: "test" })).status).toBe(403);
    const path = "/moderation/users/" + ids.user;
    expect((await post("moderator", path + "/measures", { action: "warning", reason: "Первое" })).status).toBe(204);
    expect((await post("moderator", path + "/measures", { action: "warning", reason: "Второе" })).status).toBe(204);
    const profile = await app.get("/api" + path).set(auth("moderator"));
    const warning = profile.body.warnings[0]._id;
    expect((await post("user", path + "/warnings/" + warning + "/lift", { reason: "test" })).status).toBe(403);
    expect((await post("moderator", path + "/warnings/" + warning + "/lift", { reason: "Пересмотр" })).status).toBe(204);
    expect((await post("moderator", path + "/warnings/" + warning + "/lift", { reason: "Повтор" })).status).toBe(409);
    const notice = await app.get("/api/moderation/notices").set(auth("user"));
    expect(notice.body.warnings.map((item: { reason: string }) => item.reason)).toEqual(["Второе"]);
    for (let index = 1; index <= 10; index++) {
      expect((await post("moderator", path + "/measures", { action: "warning", reason: "Проверка " + index })).status).toBe(204);
    }
    const allWarnings = await app.get("/api/moderation/notices").set(auth("user"));
    expect(allWarnings.body.warnings.map((item: { reason: string }) => item.reason)).toEqual([
      "Проверка 10", "Проверка 9", "Проверка 8", "Проверка 7", "Проверка 6",
      "Проверка 5", "Проверка 4", "Проверка 3", "Проверка 2", "Проверка 1", "Второе",
    ]);
    expect((await app.get("/api/moderation/notices").set(auth("reporter"))).body.warnings).toEqual([]);
    const history = await app.get("/api/moderation/history?user=" + ids.user).set(auth("moderator"));
    expect(history.body.items.map((item: { event: { action: string } }) => item.event.action)).toEqual(expect.arrayContaining(["warning", "liftWarning"]));
    expect((await post("moderator", path + "/measures", { action: "publishing", reason: "Спам", minutes: 2 })).status).toBe(204);
    const journal = await app.get("/api/moderation/history?action=publishing").set(auth("moderator"));
    expect(journal.body.items[0]).toMatchObject({
      kind: "user", target: String(ids.user), targetUsername: "user", actorName: "moderator",
    });
    expect((await post("user", "/posts", { content: "Blocked" })).body.restriction.kind).toBe("publishing");
    expect((await post("moderator", path + "/measures", { action: "liftPublishing", reason: "Пересмотр" })).status).toBe(204);
    expect((await post("moderator", path + "/measures", { action: "permanent", reason: "test" })).status).toBe(403);
    expect((await post("moderator", path + "/measures", { action: "temporary", reason: "Нарушение", minutes: 2 })).status).toBe(204);
    expect((await app.get("/api/users/me").set(auth("user"))).body.restriction.reason).toBe("Нарушение");
    await User.updateOne({ _id: ids.user }, { $set: { "accountRestriction.until": new Date(0) } });
    expect((await app.get("/api/users/me").set(auth("user"))).status).toBe(401);
    expect((await app.get("/api/users/me").set(auth("user", 1))).status).toBe(200);
    await User.updateOne({ _id: ids.moderator }, { $set: { role: "user" } });
    expect((await app.get("/api/moderation/users").set(auth("moderator"))).status).toBe(403);
    await User.updateOne({ _id: ids.moderator }, { $set: { role: "moderator" } });
  });

  it("lets junior moderators lift only the active publishing restrictions they imposed", async () => {
    const rolePath = "/api/moderation/users/" + ids.junior + "/role";
    const appoint = { role: "juniorModerator", reason: "Назначение" };
    expect((await app.patch(rolePath).set(auth("reporter")).send(appoint)).status).toBe(403);
    expect((await app.patch(rolePath).set(auth("moderator")).send(appoint)).status).toBe(204);
    expect((await app.get("/api/users/me").set(auth("junior"))).body.role).toBe("juniorModerator");
    expect((await app.get("/api/moderation/history").query({ user: String(ids.user) }).set(auth("junior"))).status).toBe(403);
    expect((await app.get("/api/moderation/content").set(auth("junior"))).status).toBe(403);
    expect((await app.get("/api/moderation/users/" + ids.moderator).set(auth("junior"))).status).toBe(404);
    expect((await app.patch("/api/moderation/users/" + ids.reporter + "/role").set(auth("junior")).send(appoint)).status).toBe(403);
    const userPath = "/moderation/users/" + ids.reporter;
    const measurePath = userPath + "/measures";
    const detail = () => app.get("/api" + userPath).set(auth("junior"));
    const lift = { action: "liftPublishing", reason: "Пересмотр" };
    expect((await post("junior", measurePath, { action: "temporary", reason: "Спам", minutes: 1 })).status).toBe(403);
    const indefinite = { action: "permanentPublishing", reason: "Спам" };
    expect((await post("junior", "/moderation/users/" + ids.moderator + "/measures", indefinite)).status).toBe(403);
    expect((await post("junior", measurePath, { action: "publishing", reason: "Спам", minutes: 1 })).status).toBe(204);
    expect((await detail()).body.canLiftPublishing).toBe(true);
    expect((await post("junior", measurePath, indefinite)).status).toBe(409);
    expect((await post("junior", measurePath, lift)).status).toBe(204);
    expect((await post("junior", measurePath, indefinite)).status).toBe(204);
    expect((await app.get("/api/users/me").set(auth("reporter"))).status).toBe(200);
    expect((await post("reporter", "/posts", { content: "Blocked" })).body.restriction)
      .toEqual({ kind: "publishing", reason: "Спам", until: null });
    expect((await app.get("/api/moderation/notices").set(auth("reporter"))).body.publishing)
      .toEqual({ reason: "Спам", until: null });
    expect((await detail()).body.canLiftPublishing).toBe(true);
    expect((await post("junior", measurePath, lift)).status).toBe(204);
    expect((await detail()).body.canLiftPublishing).toBe(false);
    expect((await post("junior", measurePath, indefinite)).status).toBe(204);
    expect((await post("moderator", measurePath, indefinite)).status).toBe(204);
    expect((await detail()).body.canLiftPublishing).toBe(false);
    expect((await post("junior", measurePath, lift)).status).toBe(403);
    expect((await app.get("/api/moderation/notices").set(auth("reporter"))).body.publishing)
      .toEqual({ reason: "Спам", until: null });
    expect((await post("moderator", measurePath, lift)).status).toBe(204);
    expect((await post("reporter", "/posts", { content: "Разрешено" })).status).toBe(201);
    expect((await app.patch(rolePath).set(auth("moderator")).send({ role: "user", reason: "Снятие роли" })).status).toBe(204);
    expect((await app.get("/api/moderation/users").set(auth("junior"))).status).toBe(403);
  });

  it("keeps a junior moderator's hidden post in the report queue until a senior decision", async () => {
    expect((await app.patch("/api/moderation/users/" + ids.junior + "/role").set(auth("admin"))
      .send({ role: "juniorModerator", reason: "Назначение" })).status).toBe(204);
    const entry = await Post.create({ author: ids.user, content: "Проверка" });
    const report = await Report.create({ post: entry._id, reporter: ids.reporter, reason: "spam" });
    const reportQuery = "/api/moderation/reports?kind=post&report=" + report.id;
    expect((await app.get(reportQuery).set(auth("admin"))).body.items[0].canPinPost).toBe(true);
    const path = "/moderation/content/post/" + entry.id;
    const reason = "Спам";
    expect((await app.get(reportQuery).set(auth("junior"))).body.items[0].canOpenPost).toBe(true);
    expect((await post("junior", path, { state: "removed", reportId: report.id, reason })).status).toBe(403);
    expect((await post("junior", path, { state: "hidden", reportId: report.id, reason })).status).toBe(204);
    expect((await app.get("/api/posts/" + entry.id).set(auth("reporter"))).status).toBe(404);
    const queue = await app.get(reportQuery).set(auth("moderator"));
    expect(queue.body.items[0]).toMatchObject({ status: "open", target: { moderationState: "hidden", moderationReviewPending: true } });
    expect(queue.body.items[0].canOpenPost).toBeUndefined();
    const decisionPath = "/moderation/reports/post/" + report.id;
    expect((await post("junior", decisionPath, { status: "dismissed", reason })).status).toBe(403);
    expect((await post("moderator", decisionPath, { status: "dismissed", reason })).status).toBe(409);
    expect((await post("moderator", path, { state: "hidden", reportId: report.id, reason })).status).toBe(204);
    expect((await Report.findById(report._id).lean())?.status).toBe("resolved");
    const final = await Post.findById(entry._id).lean();
    expect(final?.moderationReviewPending).toBeUndefined();
    expect(final?.moderationEvents?.map((event) => event.actorRole)).toEqual(["juniorModerator", "moderator"]);
  });

  it("lets junior moderators hide a readable post from its card without creating a report", async () => {
    const imageUrl = "/uploads/" + randomUUID().replaceAll("-", "") + ".png";
    const community = await Community.create({ slug: "hidden_post_review", name: "Проверка скрытия", creator: ids.moderator });
    const [entry, privatePost, staffPost, ownPost] = await Post.create([
      { author: ids.user, content: "Проверка скрытия", imageUrl, community: community._id, hideAuthor: true },
      { author: ids.user, content: "Личная запись", visibility: "private" },
      { author: ids.moderator, content: "Запись модератора" },
      { author: ids.junior, content: "Своя запись" },
    ]);
    const readPost = (postId: string, role: "junior" | "reporter") => app.get("/api/posts/" + postId).set(auth(role));
    expect((await readPost(entry!.id, "junior")).body.canHideForReview).toBe(true);
    expect((await readPost(entry!.id, "reporter")).body.canHideForReview).toBeUndefined();
    expect((await readPost(staffPost!.id, "junior")).body.canHideForReview).toBeUndefined();
    expect((await readPost(ownPost!.id, "junior")).body.canHideForReview).toBeUndefined();
    const privateReport = await Report.create({ post: privatePost!._id, reporter: ids.user, reason: "spam" });
    const privateQueue = await app.get("/api/moderation/reports").query({ kind: "post", report: privateReport.id }).set(auth("junior"));
    expect(privateQueue.status).toBe(200);
    expect(privateQueue.body.items[0].canOpenPost).toBeUndefined();

    const hide = { state: "hidden", reason: "Спам" };
    const path = "/moderation/content/post/" + entry!.id;
    expect((await post("junior", "/moderation/content/post/" + privatePost!.id, hide)).status).toBe(404);
    expect((await post("junior", "/moderation/content/post/" + staffPost!.id, hide)).status).toBe(403);
    expect((await post("junior", "/moderation/content/post/" + ownPost!.id, hide)).status).toBe(403);
    expect((await post("reporter", path, hide)).status).toBe(403);
    expect((await post("junior", path, hide)).status).toBe(204);
    expect((await readPost(entry!.id, "reporter")).status).toBe(404);
    expect(await Report.exists({ post: entry!._id })).toBeNull();
    const preview = (role: "junior" | "moderator" | "reporter") => app.get("/api/moderation/content")
      .query({ kind: "post", target: entry!.id }).set(auth(role));
    const image = (role: "junior" | "reporter") => app.get(`/api/moderation/content/post/${entry!.id}/images/0`).set(auth(role));
    const item = { moderationState: "hidden", moderationReviewPending: true, hiddenReason: hide.reason, content: entry!.content };
    const content = await preview("moderator");
    expect(content.body.items).toEqual([expect.objectContaining({ ...item, author: expect.objectContaining({ username: "user" }) })]);
    const ownPreview = await preview("junior");
    expect(ownPreview.status).toBe(200);
    expect(ownPreview.body.items).toEqual([expect.objectContaining(item)]);
    expect(ownPreview.body.items[0].author).toBeUndefined();
    expect((await preview("reporter")).status).toBe(403);
    expect((await image("reporter")).status).toBe(403);
    storage.getObject.mockResolvedValueOnce({ ContentType: "image/png", Body: {
      transformToWebStream: () => new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1, 2, 3])); controller.close(); } }),
    } });
    expect((await image("junior")).status).toBe(200);
    await User.updateOne({ _id: ids.reporter }, { $set: { role: "juniorModerator" } });
    try {
      expect((await preview("reporter")).body.items).toEqual([]);
      expect((await image("reporter")).status).toBe(404);
    } finally {
      await User.updateOne({ _id: ids.reporter }, { $set: { role: "user" } });
    }
    expect((await post("junior", path, { state: "published", reason: "Пересмотр" })).status).toBe(403);
    expect((await post("moderator", path, { state: "published", reason: "Пересмотр" })).status).toBe(204);
    expect((await readPost(entry!.id, "reporter")).status).toBe(200);
    expect((await preview("junior")).body.items).toEqual([]);
    expect((await image("junior")).status).toBe(404);
    const audit = (await Post.findById(entry!._id).lean())?.moderationEvents;
    expect(audit?.map(({ action, actorRole }) => [action, actorRole])).toEqual([["hidden", "juniorModerator"], ["published", "moderator"]]);

    const journal = "/api/moderation/history";
    const filter = { target: entry!.id };
    const ownHistory = await app.get(journal).query(filter).set(auth("junior"));
    expect(ownHistory.status).toBe(200);
    expect(ownHistory.body.items).toEqual([expect.objectContaining({
      target: entry!.id, kind: "post", event: expect.objectContaining({ action: "hidden", reason: hide.reason }),
    })]);
    const seniorHistory = await app.get(journal).query(filter).set(auth("moderator"));
    expect(seniorHistory.body.items.map((row: { event: { action: string } }) => row.event.action)).toEqual(["published", "hidden"]);
    await User.updateOne({ _id: ids.reporter }, { $set: { role: "juniorModerator" } });
    try {
      const anotherJunior = await app.get(journal).query(filter).set(auth("reporter"));
      expect(anotherJunior.status).toBe(200);
      expect(anotherJunior.body.items).toEqual([]);
      expect((await app.get(journal).query({ ...filter, actor: "junior" }).set(auth("reporter"))).status).toBe(403);
    } finally {
      await User.updateOne({ _id: ids.reporter }, { $set: { role: "user" } });
    }
    expect((await app.get(journal).set(auth("reporter"))).status).toBe(403);
  });

  it("lets junior moderators read every report type and decision while limiting their actions", async () => {
    const [closedPost, openPost] = await Post.create([
      { author: ids.user, content: "Отклонённая жалоба" },
      { author: ids.user, content: "Открытая жалоба" },
    ]);
    const closedReport = await Report.create({ post: closedPost!._id, reporter: ids.junior, reason: "spam" });
    const openReport = await Report.create({ post: openPost!._id, reporter: ids.junior, reason: "spam" });
    const comment = await Comment.create({ post: closedPost!._id, author: ids.user, content: "Комментарий" });
    const commentReport = await CommentReport.create({ post: closedPost!._id, comment: comment._id, reporter: ids.junior, reason: "spam" });
    const imageUrl = "/uploads/" + randomUUID().replaceAll("-", "") + ".png";
    const [wallpaper, otherWallpaper] = await Wallpaper.create([
      { author: ids.user, name: "Фон по жалобе", imageUrl },
      { author: ids.user, name: "Другой фон", imageUrl: "/uploads/" + randomUUID().replaceAll("-", "") + ".png" },
    ]);
    const wallpaperReport = await WallpaperReport.create({ wallpaper: wallpaper!._id, reporter: ids.junior, reason: "spam" });
    const legacyReport = await WallpaperReport.create({ wallpaper: otherWallpaper!._id, reporter: ids.junior, reason: "spam" });
    await WallpaperReport.collection.updateOne({ _id: legacyReport._id }, { $unset: { status: "" } });

    const dismissed = { status: "dismissed", reason: "Нарушение не обнаружено" };
    const resolved = { status: "resolved", reason: "Приняты меры" };
    expect((await post("moderator", "/moderation/reports/post/" + closedReport.id, dismissed)).status).toBe(204);
    expect((await post("moderator", "/moderation/reports/comment/" + commentReport.id, resolved)).status).toBe(204);
    expect((await post("moderator", "/moderation/content/wallpaper/" + wallpaper!.id,
      { state: "hidden", reason: "Спам", reportId: wallpaperReport.id })).status).toBe(204);

    const queue = (kind: string, status: string, report?: string) => app.get("/api/moderation/reports")
      .query({ kind, status, ...(report && { report }) }).set(auth("junior"));
    const open = await queue("all", "open");
    expect(open.status).toBe(200);
    expect(open.body.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ _id: openReport.id, kind: "post" }),
      expect.objectContaining({ _id: legacyReport.id, kind: "wallpaper" }),
    ]));
    const rejected = await queue("all", "dismissed");
    expect(rejected.status).toBe(200);
    expect(rejected.body.items).toContainEqual(expect.objectContaining({ _id: closedReport.id, status: "dismissed", decision: dismissed.reason }));
    const comments = await queue("comment", "resolved");
    expect(comments.status).toBe(200);
    expect(comments.body.items).toContainEqual(expect.objectContaining({ _id: commentReport.id, kind: "comment", decision: resolved.reason }));
    const selected = await queue("wallpaper", "all", wallpaperReport.id);
    expect(selected.status).toBe(200);
    expect(selected.body.items).toEqual([expect.objectContaining({ _id: wallpaperReport.id, kind: "wallpaper", status: "resolved" })]);
    const all = await queue("all", "all");
    expect(all.status).toBe(200);
    expect(all.body.items.map((item: { _id: string }) => item._id)).toEqual(expect.arrayContaining([
      closedReport.id, openReport.id, commentReport.id, wallpaperReport.id, legacyReport.id,
    ]));
    expect((await queue("post", "open", closedReport.id)).body.items).toEqual([]);
    expect((await app.get("/api/moderation/reports").set(auth("reporter"))).status).toBe(403);

    const hide = { state: "hidden", reason: "Спам" };
    expect((await post("junior", "/moderation/content/post/" + closedPost!.id, { ...hide, reportId: closedReport.id })).status).toBe(404);
    expect((await post("junior", "/moderation/content/comment/" + comment.id, { ...hide, reportId: commentReport.id })).status).toBe(404);
    expect((await post("junior", "/moderation/content/wallpaper/" + otherWallpaper!.id, { ...hide, reportId: legacyReport.id })).status).toBe(204);
    expect((await post("junior", "/moderation/reports/post/" + openReport.id, dismissed)).status).toBe(403);

    const imagePath = "/api/moderation/content/wallpaper/" + wallpaper!.id + "/images/0";
    storage.getObject.mockReset();
    expect((await app.get(imagePath).set(auth("junior"))).status).toBe(404);
    expect((await app.get(imagePath).query({ report: legacyReport.id }).set(auth("junior"))).status).toBe(404);
    expect((await app.get(imagePath).query({ report: wallpaperReport.id }).set(auth("reporter"))).status).toBe(403);
    expect((await app.get("/api/moderation/content/post/" + closedPost!.id + "/images/0")
      .query({ report: closedReport.id }).set(auth("junior"))).status).toBe(404);
    expect(storage.getObject).not.toHaveBeenCalled();
    storage.getObject.mockResolvedValueOnce({ ContentType: "image/png", Body: {
      transformToWebStream: () => new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1, 2, 3])); controller.close(); } }),
    } });
    const image = await app.get(imagePath).query({ report: wallpaperReport.id }).set(auth("junior"));
    expect(image.status).toBe(200);
    expect(image.headers["cache-control"]).toBe("private, no-store");
    expect(storage.getObject).toHaveBeenCalledWith(imageUrl.slice(1));
  });

  it("keeps junior hides in a separate senior review queue until the current hide is decided", async () => {
    const [confirm, restore] = await Post.create([
      { author: ids.user, content: "Проверить и подтвердить" },
      { author: ids.user, content: "Проверить и восстановить" },
    ]);
    const content = "/api/moderation/content";
    const countPath = "/api/moderation/review-count";
    const baseline = (await app.get(countPath).set(auth("moderator"))).body.count;
    expect((await app.get(countPath).set(auth("junior"))).status).toBe(403);
    expect((await app.get(countPath).set(auth("reporter"))).status).toBe(403);
    const decide = (postId: string, state: string, reviewEventId?: string) =>
      post("moderator", "/moderation/content/post/" + postId, { state, reason: "Проверка", reviewEventId });
    for (const entry of [confirm!, restore!]) {
      expect((await post("junior", "/moderation/content/post/" + entry.id, { state: "hidden", reason: "Спам" })).status).toBe(204);
    }
    expect((await app.get(countPath).set(auth("admin"))).body.count).toBe(baseline + 2);
    const queue = await app.get(content).query({ review: "pending" }).set(auth("moderator"));
    expect(queue.status).toBe(200);
    expect(queue.body.items).toEqual(expect.arrayContaining([confirm!, restore!].map(entry => expect.objectContaining({
      _id: entry.id, moderationReviewPending: true, hiddenReason: "Спам", reviewEventId: expect.stringMatching(/^[a-f0-9]{24}$/),
      author: expect.objectContaining({ username: "user" }), hiddenBy: expect.objectContaining({ username: "junior" }),
    }))));
    expect(queue.body.items.find((row: { _id: string }) => row._id === confirm!.id)).not.toHaveProperty("hiddenById");
    await User.updateOne({ _id: ids.junior }, { $set: { username: "renamed_junior" } });
    try {
      const current = await app.get(content).query({ review: "pending", target: confirm!.id }).set(auth("admin"));
      expect(current.body.items[0].hiddenBy.username).toBe("renamed_junior");
      await User.updateOne({ _id: ids.junior }, { $set: { deletionExpiresAt: new Date() } });
      const unavailable = await app.get(content).query({ review: "pending", target: confirm!.id }).set(auth("admin"));
      expect(unavailable.body.items[0].hiddenBy).toBeUndefined();
    } finally {
      await User.updateOne({ _id: ids.junior }, { $set: { username: "junior" }, $unset: { deletionExpiresAt: 1 } });
    }
    expect((await app.get(content).query({ review: "pending", kind: "post", target: confirm!.id }).set(auth("junior"))).status).toBe(403);
    const otherContent = await app.get(content).query({ kind: "post" }).set(auth("moderator"));
    expect(otherContent.body.items.map((row: { _id: string }) => row._id)).not.toContain(confirm!.id);
    const version = (postId: string) => queue.body.items.find((row: { _id: string }) => row._id === postId).reviewEventId;
    expect((await decide(confirm!.id, "hidden", version(restore!.id))).status).toBe(409);
    expect((await decide(confirm!.id, "hidden", version(confirm!.id))).status).toBe(204);
    expect((await decide(confirm!.id, "published", version(confirm!.id))).status).toBe(409);
    expect((await decide(restore!.id, "published", version(restore!.id))).status).toBe(204);
    expect((await decide(restore!.id, "hidden", version(restore!.id))).status).toBe(409);
    expect((await app.get(countPath).set(auth("moderator"))).body.count).toBe(baseline);
    expect((await app.get(content).query({ kind: "post" }).set(auth("moderator"))).body.items.map((row: { _id: string }) => row._id)).toContain(confirm!.id);
    for (const [entry, action] of [[confirm!, "hidden"], [restore!, "published"]] as const) {
      const history = await app.get("/api/moderation/history").query({ target: entry.id }).set(auth("moderator"));
      expect(history.body.items.map((row: { event: { action: string; actorRole: string } }) => [row.event.action, row.event.actorRole]))
        .toEqual([[action, "moderator"], ["hidden", "juniorModerator"]]);
    }
  });

  it("reviews comments and wallpapers hidden by junior moderators and lets seniors hide directly", async () => {
    const parent = await Post.create({ author: ids.user, content: "Родитель" });
    const comment = await Comment.create({ author: ids.user, post: parent._id, content: "Комментарий на проверку" });
    const wallpaper = await Wallpaper.create({ author: ids.user, name: "Фон на проверку", imageUrl: "/uploads/" + randomUUID().replaceAll("-", "") + ".png" });
    const commentReport = await CommentReport.create({ reporter: ids.junior, post: parent._id, comment: comment._id, reason: "spam" });
    const hide = { state: "hidden", reason: "Спам" };
    const countPath = "/api/moderation/review-count";
    const baseline = (await app.get(countPath).set(auth("moderator"))).body.count;
    expect((await app.get(`/api/posts/${parent.id}/comments`).set(auth("junior"))).body[0].canHideForReview).toBe(true);
    expect((await app.get("/api/wallpapers?view=new&page=1").set(auth("junior"))).body.items.find((row: { id: string }) => row.id === wallpaper.id).canHide).toBe(true);
    for (const [kind, entry] of [["comment", comment], ["wallpaper", wallpaper]] as const) {
      expect((await post("reporter", `/moderation/content/${kind}/${entry.id}`, hide)).status).toBe(403);
      expect((await post("junior", `/moderation/content/${kind}/${entry.id}`, hide)).status).toBe(204);
      const preview = await app.get("/api/moderation/content").query({ kind, target: entry.id }).set(auth("junior"));
      expect(preview.body.items).toEqual([expect.objectContaining({ moderationReviewPending: true })]);
    }
    expect((await app.get(`/api/posts/${parent.id}/comments`).set(auth("reporter"))).body).toEqual([]);
    expect((await app.get("/api/wallpapers?view=new&page=1").set(auth("reporter"))).body.items.some((row: { id: string }) => row.id === wallpaper.id)).toBe(false);
    expect((await app.get(countPath).set(auth("moderator"))).body.count).toBe(baseline + 2);
    await app.get("/api/moderation/reports").query({ kind: "comment", status: "open" }).set(auth("moderator"));
    expect((await CommentReport.findById(commentReport.id).lean())?.status).toBe("open");
    expect((await post("moderator", `/moderation/reports/comment/${commentReport.id}`, { status: "dismissed", reason: "Проверка" })).status).toBe(409);
    const queue = await app.get("/api/moderation/content").query({ review: "pending" }).set(auth("moderator"));
    for (const [kind, entry] of [["comment", comment], ["wallpaper", wallpaper]] as const) {
      const item = queue.body.items.find((row: { _id: string }) => row._id === entry.id);
      expect(item).toMatchObject({ kind, hiddenBy: { username: "junior" } });
      expect((await post("moderator", `/moderation/content/${kind}/${entry.id}`, { state: kind === "comment" ? "hidden" : "published", reason: "Проверка", reviewEventId: item.reviewEventId })).status).toBe(204);
    }
    expect((await CommentReport.findById(commentReport.id).lean())?.status).toBe("resolved");
    expect((await app.get(countPath).set(auth("moderator"))).body.count).toBe(baseline);
    expect((await post("moderator", `/moderation/content/wallpaper/${wallpaper.id}`, hide)).status).toBe(204);
    expect((await app.get(countPath).set(auth("moderator"))).body.count).toBe(baseline);
  });

  it("allows staff to hide their own wallpapers and those of equal or lower roles", async () => {
    const roles = ["reporter", "junior", "moderator", "admin"] as const;
    for (const [actorRank, actor] of roles.entries()) {
      const entries = await Promise.all(roles.map(author => Wallpaper.create({ author: ids[author], name: "Проверка роли", imageUrl: "/uploads/" + randomUUID().replaceAll("-", "") + ".png" })));
      const catalog = await app.get("/api/wallpapers?view=new&page=1").set(auth(actor));
      expect(catalog.status).toBe(200);
      for (const [authorRank, entry] of entries.entries()) {
        const allowed = actorRank > 0 && authorRank <= actorRank;
        expect(catalog.body.items.find((row: { id: string }) => row.id === entry.id)?.canHide).toBe(allowed);
        expect((await post(actor, `/moderation/content/wallpaper/${entry.id}`, { state: "hidden", reason: "Проверка" })).status).toBe(allowed ? 204 : 403);
        if (allowed && actor === "junior") {
          expect((await Wallpaper.findById(entry.id).lean())?.moderationReviewPending).toBe(true);
          expect((await post("moderator", `/moderation/content/wallpaper/${entry.id}`, { state: "hidden", reason: "Подтверждение" })).status).toBe(204);
        }
      }
    }
  });

  it("requires staff and a reason for deleting another user's post, and records the reason", async () => {
    const entry = await Post.create({ author: ids.user, content: "Проверка" });
    const path = "/moderation/content/post/" + entry._id;
    expect((await post("reporter", path, { state: "removed", reason: "Спам" })).status).toBe(403);
    expect((await post("moderator", path, { state: "removed", reason: "  " })).status).toBe(400);
    expect((await post("moderator", path, { state: "removed", reason: "Спам" })).status).toBe(204);
    const saved = await Post.findById(entry._id).lean();
    expect(saved?.moderationEvents).toEqual(expect.arrayContaining([expect.objectContaining({ action: "removed", reason: "Спам" })]));
  });

  it("orders moderated content by moderation time across pages", async () => {
    const older = await Post.create({ author: ids.user, content: "Старая запись" });
    const newer = await Post.create({ author: ids.user, content: "Новая запись" });
    expect((await post("moderator", `/moderation/content/post/${newer.id}`, { state: "hidden", reason: "Проверка" })).status).toBe(204);
    expect((await post("moderator", `/moderation/content/post/${older.id}`, { state: "hidden", reason: "Проверка" })).status).toBe(204);
    await Post.updateOne({ _id: newer._id }, { $set: { "moderationEvents.0.time": new Date("2020-01-01") } });
    const result = await app.get("/api/moderation/content?kind=post").set(auth("moderator"));
    expect(result.status).toBe(200);
    const order = result.body.items.map((item: { _id: string }) => item._id);
    expect(order.indexOf(older.id)).toBeLessThan(order.indexOf(newer.id));
  });

  it("lets only admins configure the public development widget and selects the latest visible post", async () => {
    const community = await Community.create({ slug: "dev_widget", name: "Разработка", creator: ids.admin });
    expect((await app.put("/api/admin/development-widget").set(auth("moderator")).send({ communitySlug: "dev_widget" })).status).toBe(403);
    expect((await app.put("/api/admin/development-widget").set(auth("admin")).send({ communitySlug: "missing" })).status).toBe(404);
    expect((await app.put("/api/admin/development-widget").set(auth("admin")).send({ communitySlug: "dev_widget" })).status).toBe(200);
    expect((await app.get("/api/development-widget")).body.post).toBeNull();
    await Post.create({ author: ids.admin, community: community._id, content: "Старая запись", createdAt: new Date("2024-01-01") });
    const newest = await Post.create({ author: ids.admin, community: community._id, content: "Новая запись", createdAt: new Date("2024-02-01") });
    await Post.create({ author: ids.admin, community: community._id, content: "Скрытая", moderationState: "hidden", createdAt: new Date("2024-03-01") });
    expect((await app.get("/api/development-widget")).body.post).toMatchObject({ id: String(newest._id), content: "Новая запись" });
    expect((await app.get("/api/site-updates")).body.posts.map((item: { id: string }) => item.id)).toEqual([String(newest._id), expect.any(String)]);
    expect((await app.put("/api/admin/development-widget").set(auth("admin")).send({ communitySlug: "" })).status).toBe(200);
    expect((await app.get("/api/development-widget")).body.post).toBeNull();
  });

  it("publishes editable site texts with administrator-only writes and a current staff list", async () => {
    const initial = await app.get("/api/site-content");
    expect(initial.status).toBe(200);
    expect(initial.body.rules).toContain("Правила сообщества Bubble");
    expect(initial.body.about).not.toContain("Cow-a-banga");
    expect(initial.body.about).toContain("Присоединяйся к разработке");
    const replacement = { ...initial.body, rules: "Обновлённые правила" };
    expect((await app.put("/api/admin/site-content").set(auth("moderator")).send(replacement)).status).toBe(403);
    expect((await app.put("/api/admin/site-content").set(auth("reporter")).send(replacement)).status).toBe(403);
    expect((await app.put("/api/admin/site-content").set(auth("admin")).send({ ...replacement, rules: " " })).status).toBe(400);
    expect((await app.put("/api/admin/site-content").set(auth("admin")).send(replacement)).status).toBe(200);
    expect((await app.get("/api/site-content")).body.rules).toBe("Обновлённые правила");
    const staff = await app.get("/api/site-team");
    expect(staff.body.members).toEqual(expect.arrayContaining([expect.objectContaining({ username: "admin", role: "admin" }), expect.objectContaining({ username: "moderator", role: "moderator" })]));
    expect(staff.body.members).not.toEqual(expect.arrayContaining([expect.objectContaining({ username: "reporter" })]));
  });

  it("stores team members by account, publishes staff roles and preserves the configured block layout", async () => {
    const groups = { developers: ["REPORTER"], artists: [], testers: ["reporter"] };
    expect((await app.put("/api/admin/site-team").set(auth("moderator")).send(groups)).status).toBe(403);
    expect((await app.put("/api/admin/site-team").set(auth("admin")).send(groups)).status).toBe(200);
    const defaults = await app.get("/api/site-team");
    expect(defaults.body).toMatchObject({
      order: SITE_TEAM_DEFAULT_ORDER, titles: SITE_TEAM_DEFAULT_TITLES, note: SITE_TEAM_DEFAULT_NOTE,
      groups: { founders: [], acknowledgements: [] },
    });
    const settings = {
      ...groups, founders: ["reporter"], acknowledgements: ["moderator"],
      order: [...SITE_TEAM_DEFAULT_ORDER].reverse(),
      titles: { ...SITE_TEAM_DEFAULT_TITLES, founders: "У истоков Bubble", juniorModerators: "Младший состав" },
    };
    expect((await app.put("/api/admin/site-team").set(auth("admin")).send(settings)).status).toBe(200);
    expect((await app.put("/api/admin/site-team").set(auth("admin"))
      .send({ ...settings, order: settings.order.map(() => "founders") })).status).toBe(400);
    expect((await app.put("/api/admin/site-team").set(auth("admin")).send(groups)).status).toBe(200);
    await User.updateOne({ _id: ids.junior }, { $set: { role: "juniorModerator" } });
    await User.updateOne({ _id: ids.reporter }, { $set: { username: "renamed", displayName: "Новое имя" } });
    const publicTeam = await app.get("/api/site-team");
    expect(publicTeam.body).toMatchObject({ order: settings.order, titles: settings.titles });
    expect(publicTeam.body.groups.developers).toEqual([]);
    expect(publicTeam.body.groups.testers).toEqual([expect.objectContaining({
      username: "renamed", displayName: "Новое имя", additionalRoles: ["developers", "founders"],
    })]);
    expect(publicTeam.body.groups.founders).toEqual([]);
    expect(publicTeam.body.groups.acknowledgements).toEqual([expect.objectContaining({ username: "moderator", additionalRoles: ["moderators"] })]);
    expect(publicTeam.body.groups.juniorModerators).toEqual([expect.objectContaining({ username: "junior" })]);
    expect(publicTeam.body.groups.moderators).toEqual([]);
    expect((await app.get("/api/admin/site-team").set(auth("admin"))).body).toMatchObject({
      developers: ["renamed"], founders: ["renamed"], acknowledgements: ["moderator"], order: settings.order, titles: settings.titles,
    });
    expect((await app.put("/api/admin/site-team").set(auth("admin")).send({ ...groups, developers: ["missing"] })).status).toBe(400);
    const participants = [
      { username: "moderator", accountId: String(ids.moderator), primaryRole: "developers", additionalRoles: ["testers", "developers"], contribution: "Проверено более 50 задач.", hidden: false },
      { username: "renamed", accountId: String(ids.reporter), primaryRole: "developers", additionalRoles: ["administrators"], contribution: "", hidden: false },
      { username: "junior", accountId: String(ids.junior), primaryRole: null, additionalRoles: ["artists"], contribution: "Описание скрытого участника", hidden: true },
    ];
    const path = "/api/admin/site-team";
    const note = "Напишите администрации, чтобы присоединиться к команде.";
    expect((await app.put(path).set(auth("admin")).send({ participants, note })).status).toBe(200);
    expect((await app.put(path).set(auth("admin"))
      .send({ ...groups, developers: ["renamed"], testers: ["renamed"] })).status).toBe(409);
    const roster = await app.get("/api/site-team");
    expect(roster.body.note).toBe(note);
    expect(roster.body.groups.developers).toEqual([
      expect.objectContaining({ username: "moderator", additionalRoles: ["testers", "moderators"], contribution: "Проверено более 50 задач." }),
      expect.objectContaining({ username: "renamed", additionalRoles: ["administrators"], role: "user" }),
    ]);
    expect(roster.body.groups.juniorModerators).toEqual([]);
    expect((await app.get(path).set(auth("admin"))).body.participants).toEqual(expect.arrayContaining([
      expect.objectContaining({ username: "junior", hidden: true, additionalRoles: ["artists"], contribution: "Описание скрытого участника" }),
    ]));
    expect((await app.put(path).set(auth("admin")).send({ participants: [participants[0], participants[0]] })).status).toBe(400);
    expect((await app.put(path).set(auth("admin")).send({ participants: [{ ...participants[1], contribution: "я".repeat(151) }] })).status).toBe(400);
    expect((await app.put(path).set(auth("reporter")).send({ participants })).status).toBe(403);
    const [moderator, reporter, junior] = participants;
    expect((await app.put(path).set(auth("admin")).send({ participants: [reporter, moderator, { ...junior, hidden: false }, {
      username: "user", primaryRole: "artists", additionalRoles: [], contribution: "", hidden: false,
    }] })).status).toBe(200);
    const updated = await app.get("/api/site-team");
    expect(updated.body.note).toBe(note);
    expect(updated.body.groups.developers.map((row: { username: string }) => row.username)).toEqual(["renamed", "moderator"]);
    expect(updated.body.groups.juniorModerators).toEqual([expect.objectContaining({ username: "junior", additionalRoles: ["artists"] })]);
    expect(updated.body.groups.artists).toEqual([expect.objectContaining({ username: "user" })]);
    expect((await app.put(path).set(auth("admin")).send({ participants, note: "" })).status).toBe(200);
    expect((await app.get("/api/site-team")).body.note).toBe("");
    await User.updateOne({ _id: ids.reporter }, { $set: { username: "reporter" }, $unset: { displayName: 1 } });
  });

  it("closes reports and prevents deleted content from being restored while retaining shared files", async () => {
    const image = "/uploads/" + randomUUID().replaceAll("-", "") + ".png";
    const source = await Post.create({ author: ids.user, content: "Запись", imageUrl: image });
    const shared = await Post.create({ author: ids.user, content: "Общая", imageUrl: image });
    await Report.create({ post: source._id, reporter: ids.reporter, reason: "spam", snapshot: { content: "Запись", author: ids.user } });
    const path = "/moderation/content/post/" + source._id;
    expect((await post("moderator", path, { state: "hidden", reason: "Спам" })).status).toBe(204);
    expect((await app.get("/api/posts/" + source._id).set(auth("reporter"))).status).toBe(404);
    expect((await app.get("/api/moderation/content/post/" + source._id + "/images/0").set(auth("reporter"))).status).toBe(403);
    expect((await app.get("/api/moderation/reports?kind=post&status=resolved").set(auth("moderator"))).body.items.some((item: { post: string }) => item.post === String(source._id))).toBe(true);
    expect((await post("moderator", path, { state: "published", reason: "Пересмотр" })).status).toBe(204);
    const results = await Promise.all([post("moderator", path, { state: "removed", reason: "Спам" }), post("admin", path, { state: "removed", reason: "Спам" })]);
    expect(results.some((result) => result.status === 204)).toBe(true);
    expect(results.every((result) => [204, 409].includes(result.status))).toBe(true);
    expect((await post("moderator", path, { state: "published", reason: "Пересмотр" })).status).toBe(409);
    const removed = await Post.findById(source._id).lean();
    expect(removed?.content).toBeUndefined();
    expect(removed?.moderationEvents?.filter((event) => event.action === "removed")).toHaveLength(1);
    expect((await Report.findOne({ post: source._id }).lean())?.snapshot?.content).toBeUndefined();
    expect(storage.deleteObject).not.toHaveBeenCalled();
    expect(await Post.exists({ _id: shared._id })).toBeTruthy();
    const legacy = await Post.create({ author: ids.user, content: "Старое", moderationState: "removed" });
    expect((await post("moderator", "/moderation/content/post/" + legacy._id, { state: "published", reason: "test" })).status).toBe(409);
    expect((await Post.findById(legacy._id).lean())?.content).toBe("Старое");
    expect((await post("moderator", "/moderation/content/post/" + legacy._id, { state: "removed", reason: "test" })).status).toBe(204);
    expect((await Post.findById(legacy._id).lean())?.content).toBeUndefined();
  });

  it("keeps deletion pending after a storage failure and safely retries", async () => {
    const image = "/uploads/" + randomUUID().replaceAll("-", "") + ".png";
    const entry = await Wallpaper.create({ author: ids.user, name: "Фон", imageUrl: image });
    await WallpaperReport.create({ wallpaper: entry._id, reporter: ids.reporter, reason: "spam" });
    storage.deleteObject.mockRejectedValueOnce(new Error("storage unavailable"));
    const path = "/moderation/content/wallpaper/" + entry._id;
    expect((await post("admin", path, { state: "removed", reason: "Спам" })).status).toBe(500);
    const pending = await Wallpaper.findById(entry._id).lean();
    expect(pending?.deletionPending).toBe(true);
    expect(pending?.deletionPendingImages).toEqual([image]);
    expect((await request(createApp()).get(image)).status).toBe(404);
    expect((await post("admin", path, { state: "removed", reason: "Спам" })).status).toBe(204);
    const done = await Wallpaper.findById(entry._id).lean();
    expect(done?.deletionPending).toBeUndefined();
    expect(done?.name).toBeUndefined();
    expect(done?.moderationEvents?.filter((event) => event.action === "removed")).toHaveLength(1);
    expect(storage.deleteObject).toHaveBeenCalledTimes(2);
  });

  it("allows an author to remove a recent wallpaper from the catalog without preventing moderation", async () => {
    const author = await User.create({ username: "wallpaper_author", email: "wallpaper_author@example.invalid", passwordHash: "test", emailVerified: true });
    const authorAuth = { Authorization: "Bearer " + signAccessToken(String(author._id)) };
    const createWallpaper = (name: string) => Wallpaper.create({ author: author._id, name, imageUrl: "/uploads/" + randomUUID().replaceAll("-", "") + ".png" });
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR2QAAAAASUVORK5CYII=", "base64");
    const published = await app.post("/api/wallpapers").set(authorAuth).field("name", "Withdrawal check").attach("file", png, "pixel.png");
    expect(published.status).toBe(201);
    const recent = (await Wallpaper.findOne({ imageUrl: published.body.url }))!;
    const old = await createWallpaper("Withdrawal expired");
    await Wallpaper.collection.updateOne({ _id: old._id }, { $set: { createdAt: new Date(Date.now() - 300_000) } });
    const path = `/api/wallpapers/${recent._id}`;
    const read = (headers: { Authorization: string }) => app.get("/api/wallpapers").query({ q: "Withdrawal check", view: "new" }).set(headers);
    expect((await read(authorAuth)).body.items).toMatchObject([{ id: String(recent._id), mine: true, deleteUntil: expect.any(Number) }]);
    expect((await read(auth("reporter"))).body.items[0].deleteUntil).toBeUndefined();
    expect((await app.delete(path).set(auth("reporter"))).status).toBe(403);
    expect((await app.delete(`/api/wallpapers/${old._id}`).set(authorAuth)).status).toBe(403);
    const responses = await Promise.all([app.delete(path).set(authorAuth), app.delete(path).set(authorAuth)]);
    expect(responses.map(({ status }) => status).sort()).toEqual([204, 403]);
    expect((await read(authorAuth)).body.items).toEqual([]);
    expect((await read(auth("reporter"))).body.items).toEqual([]);
    expect((await app.put(`${path}/favorite`).set(auth("reporter"))).status).toBe(404);
    expect((await post("moderator", `/moderation/content/wallpaper/${recent._id}`, { state: "hidden", reason: "Проверка" })).status).toBe(204);
    expect((await post("moderator", `/moderation/content/wallpaper/${recent._id}`, { state: "published", reason: "Пересмотр" })).status).toBe(204);
    expect((await read(authorAuth)).body.items).toEqual([]);
  });

  it("preserves historical accounts and closes comment and wallpaper reports", async () => {
    const legacyId = new mongoose.Types.ObjectId();
    await User.create({ _id: legacyId, username: "legacy", email: "legacy@example.invalid", passwordHash: "test", banned: true });
    await User.collection.updateOne({ _id: legacyId }, { $unset: { sessionVersion: "", accountRestriction: "", publishingRestriction: "", moderationEvents: "" } });
    const legacyAuth = { Authorization: "Bearer " + signAccessToken(String(legacyId)) };
    expect((await app.get("/api/users/me").set(legacyAuth)).status).toBe(403);
    await User.updateOne({ _id: legacyId }, { $set: { banned: false } });
    expect((await app.get("/api/users/me").set(legacyAuth)).status).toBe(200);
    const parent = await Post.create({ author: ids.user, content: "Parent" });
    const comment = await Comment.create({ author: ids.user, post: parent._id, content: "Comment" });
    const otherComment = await Comment.create({ author: ids.user, post: parent._id, content: "Existing report" });
    const earlierComment = await Comment.create({ author: ids.user, post: parent._id, content: "Earlier report" });
    // The upstream database may already have the uniqueness index from the original CMS model.
    await CommentReport.collection.createIndex({ reporter: 1, post: 1 }, { unique: true });
    const existingReport = await CommentReport.collection.insertOne({
      post: otherComment._id,
      reporter: ids.reporter,
      reason: "spam",
      status: "open",
      snapshot: { parent: parent._id, author: ids.user, content: otherComment.content },
      createdAt: new Date(),
    });
    const earlierReport = await CommentReport.create({
      post: parent._id,
      comment: earlierComment._id,
      reporter: ids.reporter,
      reason: "spam",
    });
    expect((await post("reporter", `/posts/${parent._id}/comments/${otherComment._id}/report`, { reason: "spam" })).status).toBe(409);
    expect((await post("reporter", `/posts/${parent._id}/comments/${earlierComment._id}/report`, { reason: "spam" })).status).toBe(409);
    expect((await post("reporter", `/posts/${parent._id}/comments/${comment._id}/report`, { reason: "spam" })).status).toBe(201);
    const report = (await CommentReport.findOne({ comment: comment._id }).lean())!;
    const queue = await app.get("/api/moderation/reports?kind=comment&status=open").set(auth("moderator"));
    expect(queue.status).toBe(200);
    expect(queue.body.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ _id: String(report._id), post: String(comment._id), kind: "comment", target: expect.objectContaining({ content: "Comment" }) }),
      expect.objectContaining({ _id: String(existingReport.insertedId), post: String(otherComment._id) }),
      expect.objectContaining({ _id: String(earlierReport._id), post: String(earlierComment._id) }),
    ]));
    expect((await post("moderator", `/moderation/content/comment/${otherComment._id}`, { state: "hidden", reason: "Спам", reportId: String(existingReport.insertedId) })).status).toBe(204);
    expect((await post("moderator", `/moderation/content/comment/${earlierComment._id}`, { state: "hidden", reason: "Спам", reportId: String(earlierReport._id) })).status).toBe(204);
    const path = "/moderation/content/comment/" + comment._id;
    expect((await post("moderator", path, { state: "hidden", reason: "Спам", reportId: String(report._id) })).status).toBe(204);
    expect((await CommentReport.findById(report._id).lean())?.status).toBe("resolved");
    expect((await app.get("/api/posts/" + parent._id + "/comments").set(auth("reporter"))).body).toEqual([]);
    expect((await post("moderator", path, { state: "published", reason: "Пересмотр" })).status).toBe(204);
    expect((await post("moderator", path, { state: "removed", reason: "Спам" })).status).toBe(204);
    expect((await Comment.findById(comment._id).lean())?.content).toBeUndefined();
    expect((await CommentReport.findById(report._id).lean())?.snapshot?.content).toBeUndefined();
    const wallpaper = await Wallpaper.create({ author: ids.user, name: "Фон", imageUrl: "/uploads/" + randomUUID().replaceAll("-", "") + ".png" });
    const wallpaperReport = await WallpaperReport.create({ wallpaper: wallpaper._id, reporter: ids.reporter, reason: "spam" });
    expect((await post("moderator", "/moderation/content/wallpaper/" + wallpaper._id, { state: "hidden", reason: "Спам", reportId: String(wallpaperReport._id) })).status).toBe(204);
    expect((await WallpaperReport.findById(wallpaperReport._id).lean())?.status).toBe("resolved");
    expect((await app.get("/api/wallpapers?view=new&page=1").set(auth("reporter"))).body.items.some((item: { id: string }) => item.id === String(wallpaper._id))).toBe(false);
    expect((await post("moderator", "/moderation/content/wallpaper/" + wallpaper._id, { state: "published", reason: "Пересмотр" })).status).toBe(204);
  });
});
