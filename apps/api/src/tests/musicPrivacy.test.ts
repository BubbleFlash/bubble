import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Types } from "mongoose";
import { env } from "../config/env.js";
import { createApp } from "../app.js";
import { User } from "../models/User.js";
import { Follow } from "../models/Follow.js";
import { UserMusic } from "../models/UserMusic.js";
import { MusicTrack } from "../models/MusicTrack.js";
import { signAccessToken } from "../utils/tokens.js";

const app = createApp();
const ownerId = "507f1f77bcf86cd799439011";
const viewerId = "507f1f77bcf86cd799439012";
const token = (id: string) => `Bearer ${signAccessToken(id)}`;

afterEach(() => vi.restoreAllMocks());

describe("music library privacy", () => {
  it("returns batch membership only for the authenticated user", async () => {
    const trackId = "507f1f77bcf86cd799439013";
    const find = vi.spyOn(UserMusic, "find").mockImplementation((() => ({ select: () => ({ lean: async () => [{ trackId: new Types.ObjectId(trackId) }] }) })) as never);
    expect((await request(app).post("/api/music/library/status").send({ ids: [trackId] })).status).toBe(401);
    const response = await request(app).post("/api/music/library/status").set("Authorization", token(viewerId)).send({ ids: [trackId] });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ids: [trackId] });
    expect((find.mock.calls[0] as unknown as [unknown])[0]).toEqual({ userId: viewerId, trackId: { $in: [trackId] } });
    expect((await request(app).post("/api/music/library/status").set("Authorization", token(viewerId)).send({ ids: ["invalid"] })).status).toBe(400);
  });
  it("defaults new users to everyone", () => {
    expect(new User().musicLibraryVisibility).toBe("everyone");
  });

  it.each(["/api/users/me/music-settings", "/api/users/owner/music"])("requires authorization for %s", async (url) => {
    expect((await request(app).get(url)).status).toBe(401);
  });

  it("rejects invalid settings before updating a user", async () => {
    const update = vi.spyOn(User, "findByIdAndUpdate");
    const response = await request(app).patch("/api/users/me/music-settings").set("Authorization", token(viewerId)).send({ visibility: "unknown" });
    expect(response.status).toBe(400);
    expect(update).not.toHaveBeenCalled();
  });

  it("uses everyone for an existing user with no setting", async () => {
    vi.spyOn(User, "findById").mockImplementation((() => ({ select: () => ({ lean: async () => ({}) }) })) as never);
    const response = await request(app).get("/api/users/me/music-settings").set("Authorization", token(ownerId));
    expect(response.body).toEqual({ visibility: "everyone", showNowPlaying: true });
  });

  it.each(["friends", "private"])("updates only the authenticated user's setting to %s", async (visibility) => {
    const update = vi.spyOn(User, "findByIdAndUpdate").mockImplementation((() => ({ lean: async () => ({ musicLibraryVisibility: visibility }) })) as never);
    const response = await request(app).patch("/api/users/me/music-settings").set("Authorization", token(ownerId)).send({ visibility });
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(ownerId, { musicLibraryVisibility: visibility }, { new: true, runValidators: true });
    expect(response.body).toEqual({ visibility, showNowPlaying: true });
    expect((await request(app).patch("/api/users/other/music-settings").set("Authorization", token(ownerId)).send({ visibility: "private" })).status).toBe(404);
  });

  it("302 checks playback privacy before looking up a track, including on an existing subscription", async () => {
    const original = env.REALTIME_SECRET;
    env.REALTIME_SECRET = "local-test".repeat(4);
    try {
      const body = { ownerId, viewerId, trackId: "507f1f77bcf86cd799439013" };
      const path = "/api/internal/profile-playback";
      const read = () => request(app).post(path).set("Authorization", "Bearer " + env.REALTIME_SECRET).send(body);
      await request(app).post(path).set("Authorization", token(viewerId)).send(body).expect(404);
      const owner = { _id: new Types.ObjectId(ownerId), musicLibraryVisibility: "private", showNowPlaying: true };
      vi.spyOn(User, "findById").mockImplementation((() => ({ select: () => ({ lean: async () => owner }) })) as never);
      const lookup = vi.spyOn(MusicTrack, "findById").mockImplementation((() => ({
        select: () => ({ lean: async () => ({ title: "Test", artist: "Example", storageKey: "private" }) }),
      })) as never);
      expect((await read()).body).toBeNull();
      owner.musicLibraryVisibility = "everyone";
      owner.showNowPlaying = false;
      expect((await read()).body).toBeNull();
      expect(lookup).not.toHaveBeenCalled();
      owner.showNowPlaying = true;
      const response = await read();
      expect(response.body).toMatchObject({ title: "Test", artist: "Example", id: body.trackId });
      expect(response.body).not.toHaveProperty("storageKey");
    } finally { env.REALTIME_SECRET = original; }
  });

  it("302 toggles playback without overwriting a concurrent library privacy change", async () => {
    const update = vi.spyOn(User, "findByIdAndUpdate").mockImplementation((() => ({
      lean: async () => ({ musicLibraryVisibility: "private", showNowPlaying: false }),
    })) as never);
    const url = "/api/users/me/music-settings";
    await request(app).patch(url).set("Authorization", token(ownerId)).send({}).expect(400);
    const response = await request(app).patch(url).set("Authorization", token(ownerId)).send({ showNowPlaying: false }).expect(200);
    expect(update).toHaveBeenCalledWith(ownerId, { showNowPlaying: false }, { new: true, runValidators: true });
    expect(response.body).toEqual({ visibility: "private", showNowPlaying: false });
  });

  it("returns hidden before querying the library", async () => {
    vi.spyOn(User, "findOne").mockImplementation((() => ({ collation: () => ({ lean: async () => ({ _id: new Types.ObjectId(ownerId), musicLibraryVisibility: "private" }) }) })) as never);
    const find = vi.spyOn(UserMusic, "find");
    const response = await request(app).get("/api/users/OWNER/music").set("Authorization", token(viewerId));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "hidden" });
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(find).not.toHaveBeenCalled();
  });

  it.each([undefined, "everyone", "friends", "private"])("lets the owner read a library with visibility %s", async (visibility) => {
    vi.spyOn(User, "findOne").mockImplementation((() => ({ collation: () => ({ lean: async () => ({ _id: new Types.ObjectId(ownerId), musicLibraryVisibility: visibility }) }) })) as never);
    vi.spyOn(UserMusic, "find").mockImplementation((() => ({ sort: () => ({ limit: () => ({ lean: async () => [] }) }), lean: async () => [] })) as never);
    vi.spyOn(MusicTrack, "find").mockImplementation((() => ({ lean: async () => [] })) as never);
    const response = await request(app).get("/api/users/owner/music").set("Authorization", token(ownerId));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "visible", tracks: [], nextCursor: null });
  });

  it.each([
    [false, false, "hidden"],
    [true, false, "hidden"],
    [false, true, "hidden"],
    [true, true, "visible"],
  ] as const)("checks both follows (%s and %s) before returning a friends-only library", async (outgoing, incoming, status) => {
    const owner = new Types.ObjectId(ownerId);
    vi.spyOn(User, "findOne").mockImplementation((() => ({ collation: () => ({ lean: async () => ({ _id: owner, musicLibraryVisibility: "friends" }) }) })) as never);
    const followId = new Types.ObjectId();
    const follows = vi.spyOn(Follow, "exists")
      .mockResolvedValueOnce(outgoing ? { _id: followId } : null)
      .mockResolvedValueOnce(incoming ? { _id: followId } : null);
    const library = vi.spyOn(UserMusic, "find").mockImplementation((() => ({ sort: () => ({ limit: () => ({ lean: async () => [] }) }), lean: async () => [] })) as never);
    vi.spyOn(MusicTrack, "find").mockImplementation((() => ({ lean: async () => [] })) as never);
    const response = await request(app).get("/api/users/owner/music").set("Authorization", token(viewerId));
    expect(response.status).toBe(200);
    expect(response.body).toEqual(status === "visible" ? { status, tracks: [], nextCursor: null } : { status });
    expect(follows).toHaveBeenCalledWith({ follower: viewerId, following: owner });
    expect(follows).toHaveBeenCalledWith({ follower: owner, following: viewerId });
    if (status === "hidden") expect(library).not.toHaveBeenCalled();
  });

  it("paginates using timestamp and id and keeps viewer dates separate", async () => {
    vi.spyOn(User, "findOne").mockImplementation((() => ({ collation: () => ({ lean: async () => ({ _id: new Types.ObjectId(ownerId) }) }) })) as never);
    const date = new Date("2026-01-01T00:00:00Z");
    const entries = Array.from({ length: 6 }, (_, index) => ({ _id: new Types.ObjectId((100 - index).toString(16).padStart(24, "0")), trackId: new Types.ObjectId((200 - index).toString(16).padStart(24, "0")), createdAt: date }));
    const viewedDate = new Date("2026-02-01T00:00:00Z");
    const queries: Array<Record<string, unknown>> = [];
    vi.spyOn(UserMusic, "find").mockImplementation(((query: Record<string, unknown>) => {
      queries.push(query);
      return {
        sort: () => ({ limit: () => ({ lean: async () => "$or" in query ? [entries[5]] : entries }) }),
        lean: async () => [{ trackId: entries[0]!.trackId, createdAt: viewedDate }],
      };
    }) as never);
    vi.spyOn(MusicTrack, "find").mockImplementation((() => ({ lean: async () => entries.map((entry) => ({ _id: entry.trackId, title: "Title", artist: "Artist", mimeType: "audio/mpeg", size: 1, duration: null })) })) as never);
    const first = await request(app).get("/api/users/owner/music").set("Authorization", token(viewerId));
    expect(first.body.tracks).toHaveLength(5);
    expect(first.body.tracks[0].addedAt).toBe(viewedDate.toISOString());
    expect(first.body.tracks[1].addedAt).toBeNull();
    const second = await request(app).get("/api/users/owner/music").query({ cursor: first.body.nextCursor }).set("Authorization", token(viewerId));
    expect(second.body.tracks).toHaveLength(1);
    expect(second.body.tracks[0].id).not.toBe(first.body.tracks[0].id);
    expect(queries.some((query) => "$or" in query)).toBe(true);
  });
});
