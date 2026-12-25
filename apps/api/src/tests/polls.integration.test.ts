import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import { PollVote } from "../models/PollVote.js";
import { User } from "../models/User.js";
import { Conversation } from "../models/Conversation.js";
import { Community } from "../models/Community.js";
import { Membership } from "../models/Membership.js";
import { Follow } from "../models/Follow.js";
import { Post } from "../models/Post.js";
import * as realtime from "../services/realtime.js";
import { signAccessToken } from "../utils/tokens.js";

const port = process.env.BUBBLE_POLL_TEST_MONGO_PORT;
const integration = port && /^\d{1,5}$/.test(port) ? describe : describe.skip;

integration("polls in posts and messages on isolated MongoDB", () => {
  const dbName = `bubble_poll_test_${randomUUID().replaceAll("-", "")}`;
  const api = request(createApp());
  const users = ["alice", "boris", "vera"] as const;
  type Person = (typeof users)[number];
  const ids = new Map<Person, string>();
  const auth = (person: Person) => ({ Authorization: `Bearer ${signAccessToken(ids.get(person)!)}` });
  const poll = { question: "Какой вариант?", options: ["Первый", "Второй", "Третий"], resultsVisibility: "always" };
  let ownsDatabase = false;

  beforeAll(async () => {
    await mongoose.connect(`mongodb://127.0.0.1:${port}/${dbName}`, { serverSelectionTimeoutMS: 3000, autoCreate: false, autoIndex: false });
    if ((await mongoose.connection.db!.listCollections().toArray()).length) throw new Error("Expected a new database");
    ownsDatabase = true;
    await Promise.all([PollVote.createIndexes(), Conversation.createIndexes(), Membership.createIndexes(), Follow.createIndexes(), Post.createIndexes()]);
    const docs = await User.create(users.map((username) => ({ username, email: `${username}@example.invalid`, passwordHash: "test" })));
    users.forEach((name, index) => ids.set(name, docs[index]!.id));
  });
  beforeEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    if (ownsDatabase && mongoose.connection.name === dbName) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it("validates poll-only posts, counts distinct voters, protects private posts and handles deletion", async () => {
    const create = (input: object) => api.post("/api/posts/poll").set(auth("alice")).send(input);
    for (const invalid of [{ ...poll, options: ["Первый"] }, { ...poll, options: ["A", " "] }, { ...poll, question: " " }]) {
      await create({ content: "", poll: invalid }).expect(400);
    }
    const created = await create({ content: "Подпись к опросу", poll }).expect(201);
    const id = created.body.id;
    expect(created.body.poll).toMatchObject({ question: poll.question, totalVotes: 0, myVote: null });
    const path = `/api/posts/${id}/poll/vote`;
    const vote = (person: Person, option: number) => api.put(path).set(auth(person)).send({ option });
    await vote("boris", 3).expect(400);
    await api.put(path).send({ option: 0 }).expect(401);
    await Promise.all(Array.from({ length: 5 }, () => vote("boris", 0).expect(200)));
    await vote("vera", 1).expect(200);
    await vote("boris", 2).expect(409);
    await api.delete(path).set(auth("boris")).expect(200);
    const result = await vote("boris", 2).expect(200);
    expect(result.body).toMatchObject({ question: poll.question, totalVotes: 2, myVote: 2, options: [
      { text: "Первый", votes: 0, percent: 0 }, { text: "Второй", votes: 1, percent: 50 }, { text: "Третий", votes: 1, percent: 50 },
    ] });
    await api.patch(`/api/posts/${id}`).set(auth("alice")).send({ content: "" }).expect(200);
    const author = await api.get(`/api/posts/${id}`).set(auth("alice")).expect(200);
    expect(author.body.poll).toMatchObject({ myVote: null, myVotes: [], totalVotes: 2, options: result.body.options, canClose: true });
    const publicPost = await api.get(`/api/public/posts/${id}`).expect(200);
    expect(publicPost.body.poll).toMatchObject({ myVote: null, totalVotes: 2, options: result.body.options });
    const feed = await api.get("/api/posts?feed=all").set(auth("boris")).expect(200);
    expect(feed.body.items.find((post: { id: string }) => post.id === id).poll).toEqual(result.body);
    const repost = await api.post("/api/posts/reposts").set(auth("boris")).send({ source: { post: id } }).expect(201);
    expect(repost.body.repost.poll).toEqual(result.body);

    const privatePost = await create({ content: "", poll, visibility: "private" }).expect(201);
    await api.put(`/api/posts/${privatePost.body.id}/poll/vote`).set(auth("boris")).send({ option: 0 }).expect(404);
    await api.delete(`/api/posts/${id}`).set(auth("alice")).expect(204);
    await vote("alice", 0).expect(404);
    expect(await PollVote.countDocuments({ kind: "post", target: id })).toBe(0);
  });

  it("shows new poll results to the author and voters while preserving earlier polls", async () => {
    const input = { question: poll.question, options: poll.options, anonymous: false };
    const created = await api.post("/api/posts/poll").set(auth("alice")).send({ content: "", poll: input }).expect(201);
    const id = created.body.id;
    expect(created.body.poll).toMatchObject({ resultsVisibility: "afterVote", resultsVisible: true, totalVotes: 0 });
    const beforeVote = await api.get(`/api/posts/${id}`).set(auth("boris")).expect(200);
    expect(beforeVote.body.poll).toMatchObject({ resultsVisibility: "afterVote", resultsVisible: false });
    expect(beforeVote.body.poll.totalVotes).toBeUndefined();
    expect(beforeVote.body.poll.options[0].votes).toBeUndefined();
    const path = `/api/posts/${id}/poll`;
    const pollChanged = vi.spyOn(realtime, "emitToUsers");
    const voted = await api.put(path + "/vote").set(auth("boris")).send({ option: 0 }).expect(200);
    expect(pollChanged).toHaveBeenCalledWith([expect.anything()], "poll:changed", { postId: id });
    const recipients = pollChanged.mock.calls.find(call => call[1] === "poll:changed")?.[0];
    expect(recipients?.map(String)).toEqual([ids.get("alice")]);
    expect(voted.body).toMatchObject({ resultsVisible: true, totalVotes: 1 });
    const author = await api.get(`/api/posts/${id}`).set(auth("alice")).expect(200);
    expect(author.body.poll).toMatchObject({ totalVotes: 1, resultsVisible: true, myVote: null, myVotes: [] });
    const authorFeed = await api.get("/api/posts?feed=all").set(auth("alice")).expect(200);
    expect(authorFeed.body.items.find((post: { id: string }) => post.id === id)?.poll).toMatchObject({ totalVotes: 1, resultsVisible: true, myVotes: [] });
    await api.get(path + "/voters").set(auth("alice")).expect(200);
    await api.get(path + "/voters?option=0").set(auth("alice")).expect(200);
    await api.get(path + "/voters?option=0").set(auth("vera")).expect(403);
    const cancelled = await api.delete(path + "/vote").set(auth("boris")).expect(200);
    expect(cancelled.body.resultsVisible).toBe(false);
    expect(cancelled.body.totalVotes).toBeUndefined();
    const closed = await api.patch(path).set(auth("alice")).expect(200);
    expect(closed.body).toMatchObject({ resultsVisible: true, totalVotes: 0 });
    const old = await Post.create({ author: ids.get("alice"), content: "", poll: input });
    const oldResult = await api.get(`/api/posts/${old.id}`).set(auth("boris")).expect(200);
    expect(oldResult.body.poll).toMatchObject({ resultsVisibility: "always", resultsVisible: true, totalVotes: 0 });
    const emit = vi.spyOn(realtime, "emitToUsers");
    const message = await api.post("/api/messages/with/vera/poll").set(auth("alice")).send({ poll: input }).expect(201);
    expect(message.body.message.poll).toMatchObject({ resultsVisibility: "afterVote", resultsVisible: true, totalVotes: 0 });
    const recipient = await api.get(`/api/messages/${message.body.conversationId}`).set(auth("vera")).expect(200);
    expect(recipient.body.items[0].poll).toMatchObject({ resultsVisibility: "afterVote", resultsVisible: false });
    expect(recipient.body.items[0].poll.totalVotes).toBeUndefined();
    expect(emit).toHaveBeenCalledWith([ids.get("alice")], "message:new", expect.objectContaining({ message: expect.objectContaining({ poll: expect.objectContaining({ resultsVisible: true, totalVotes: 0 }) }) }));
    expect(emit).toHaveBeenCalledWith([ids.get("vera")], "message:new", expect.objectContaining({ message: expect.objectContaining({ poll: expect.objectContaining({ resultsVisible: false }) }) }));
    emit.mockClear();
    const hidden = await api.post(`/api/messages/${message.body.conversationId}/poll`).set(auth("alice")).send({ poll: { ...input, resultsVisibility: "afterClose" } }).expect(201);
    expect(hidden.body.poll).toMatchObject({ resultsVisibility: "afterClose", resultsVisible: true, totalVotes: 0 });
    expect(emit).toHaveBeenCalledWith([ids.get("alice")], "message:new", expect.objectContaining({ message: expect.objectContaining({ poll: expect.objectContaining({ resultsVisible: true, totalVotes: 0 }) }) }));
    expect(emit).toHaveBeenCalledWith([ids.get("vera")], "message:new", expect.objectContaining({ message: expect.objectContaining({ poll: expect.objectContaining({ resultsVisible: false }) }) }));
    const hiddenPath = `/api/messages/${message.body.conversationId}/items/${hidden.body.id}/poll`;
    const hiddenVote = await api.put(hiddenPath + "/vote").set(auth("vera")).send({ option: 1 }).expect(200);
    expect(hiddenVote.body).toMatchObject({ resultsVisible: false, myVotes: [1] });
    expect(hiddenVote.body.totalVotes).toBeUndefined();
    const senderPage = await api.get(`/api/messages/${message.body.conversationId}`).set(auth("alice")).expect(200);
    expect(senderPage.body.items.find((item: { id: string }) => item.id === hidden.body.id)?.poll).toMatchObject({ resultsVisible: true, totalVotes: 1, myVotes: [] });
    await api.get(hiddenPath + "/voters").set(auth("alice")).expect(200);
    await api.get(hiddenPath + "/voters").set(auth("vera")).expect(403);
  });

  it("supports multiple answers, hidden results, explicit cancellation and closure", async () => {
    const created = await api.post("/api/posts/poll").set(auth("alice")).send({ content: "", poll: { ...poll, multiple: true, anonymous: false, resultsVisibility: "afterClose", allowRevote: false } }).expect(201);
    const path = `/api/posts/${created.body.id}/poll`;
    expect(created.body.poll).toMatchObject({ resultsVisible: true, totalVotes: 0, myVotes: [], canViewVoters: true });
    const pollChanged = vi.spyOn(realtime, "emitToUsers");
    const first = await api.put(path + "/vote").set(auth("boris")).send({ options: [0,2] }).expect(200);
    const recipients = pollChanged.mock.calls.filter(call => call[1] === "poll:changed").map(call => call[0].map(String));
    expect(recipients).toEqual([[ids.get("alice")]]);
    expect(first.body).toMatchObject({ myVotes: [0,2], resultsVisible: false });
    expect(first.body.options[0].votes).toBeUndefined();
    await api.delete(path+"/vote").set(auth("boris")).expect(403);
    const author = await api.get(`/api/posts/${created.body.id}`).set(auth("alice")).expect(200);
    expect(author.body.poll).toMatchObject({ resultsVisible: true, totalVotes: 1, myVotes: [], options: [{ votes: 1, percent: 100 }, { votes: 0, percent: 0 }, { votes: 1, percent: 100 }] });
    expect((await api.get(path+"/voters").set(auth("alice")).expect(200)).body.items).toHaveLength(1);
    await api.get(path+"/voters").set(auth("boris")).expect(403);
    const other = await api.get(`/api/posts/${created.body.id}`).set(auth("vera")).expect(200);
    expect(other.body.poll).toMatchObject({ resultsVisible: false, myVotes: [] });
    expect(other.body.poll.totalVotes).toBeUndefined();
    await api.patch(path).set(auth("boris")).expect(403);
    await api.put(path + "/vote").set(auth("vera")).send({ options: [0,1] }).expect(200);
    const closed = await api.patch(path).set(auth("alice")).expect(200);
    expect(closed.body).toMatchObject({ closed: true, totalVotes: 2, options: [{ votes: 2, percent: 100 }, { votes: 1, percent: 50 }, { votes: 1, percent: 50 }] });
    expect((await api.get(path+"/voters").set(auth("alice")).expect(200)).body.items).toHaveLength(2);
    expect((await api.get(path+"/voters?option=0").set(auth("alice")).expect(200)).body.items).toHaveLength(2);
    expect((await api.get(path+"/voters?option=1").set(auth("alice")).expect(200)).body.items.map((item: { id: string }) => item.id)).toEqual([ids.get("vera")]);
    expect((await api.get(path+"/voters?option=2").set(auth("alice")).expect(200)).body.items.map((item: { id: string }) => item.id)).toEqual([ids.get("boris")]);
    await api.put(path + "/vote").set(auth("alice")).send({ options: [0] }).expect(409);
    const closesAt = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
    const expired = new Date(Date.now() - 60_000).toISOString();
    await api.post("/api/posts/poll").set(auth("alice")).send({ content: "", poll: { ...poll, closesAt: expired } }).expect(400);
    await api.post("/api/posts/poll").set(auth("alice")).send({ content: "", poll: { ...poll, closesAt, durationMinutes: 1 } }).expect(400);
    const legacy = await api.post("/api/posts/poll").set(auth("alice")).send({ content: "", poll: { ...poll, durationMinutes: 1 } }).expect(201);
    expect(Date.parse(legacy.body.poll.closesAt)).toBeGreaterThan(Date.now());
    const timed = await api.post("/api/posts/poll").set(auth("alice")).send({ content: "", poll: { ...poll, closesAt } }).expect(201);
    expect(timed.body.poll.closesAt).toBe(closesAt);
    await Post.updateOne({ _id: timed.body.id }, { $set: { "poll.closesAt": new Date(Date.now() - 1) } });
    await api.put(`/api/posts/${timed.body.id}/poll/vote`).set(auth("boris")).send({ option: 0 }).expect(409);
  });

  it("paginates voters by answer, including legacy votes and multiple choices", async () => {
    const created = await api.post("/api/posts/poll").set(auth("alice")).send({ content: "", poll: { ...poll, anonymous: false, multiple: true } }).expect(201);
    const target = created.body.id;
    const people = await User.insertMany(Array.from({ length: 53 }, (_, index) => ({
      username: `pollvoter${index}`, email: `pollvoter${index}@example.invalid`, passwordHash: "fixture",
    })));
    await PollVote.insertMany(people.map((person, index) => ({
      _id: `post:${target}:${person.id}`,
      kind: "post", target, user: person._id,
      ...(index === 0 ? { option: 0 } : index === 1 ? { option: 0, options: [] } : { options: index === 52 ? [2] : index === 2 ? [0, 1] : [0] }),
    })));
    const path = `/api/posts/${target}/poll/voters`;
    const get = (query: string) => api.get(path + query).set(auth("alice"));
    const first = (await get("?option=0").expect(200)).body;
    expect(first.items).toHaveLength(50);
    expect(first.nextCursor).toBeTruthy();
    const last = (await get("?option=0&after=" + encodeURIComponent(first.nextCursor)).expect(200)).body;
    expect(last.items).toHaveLength(2);
    expect(last.nextCursor).toBeNull();
    const voters = [...first.items, ...last.items];
    expect(new Set(voters.map((item: { id: string }) => item.id))).toEqual(new Set(people.slice(0, 52).map(person => person.id)));
    expect(voters.find(item => item.id === people[0]!.id).options).toEqual([0]);
    expect(voters.find(item => item.id === people[1]!.id).options).toEqual([0]);
    expect((await get("?option=1").expect(200)).body.items).toMatchObject([{ id: people[2]!.id, options: [0, 1] }]);
    expect((await get("?option=2").expect(200)).body.items).toMatchObject([{ id: people[52]!.id, options: [2] }]);
    expect((await get("").expect(200)).body.items).toHaveLength(50);
    await get("?option=3").expect(400);
    await get("?option=bad").expect(400);
  });

  it("creates a conversation with a poll, keeps it through text edits, restricts voting and reports percentages", async () => {
    await api.post("/api/messages/with/boris/poll").set(auth("alice")).send({ poll: { ...poll, options: ["A"] } }).expect(400);
    const closesAt = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
    const expired = new Date(Date.now() - 60_000).toISOString();
    const conversationsBefore = await Conversation.countDocuments();
    await api.post("/api/messages/with/boris/poll").set(auth("alice")).send({ poll: { ...poll, closesAt: expired } }).expect(400);
    expect(await Conversation.countDocuments()).toBe(conversationsBefore);
    const created = await api.post("/api/messages/with/boris/poll").set(auth("alice")).send({ poll: { ...poll, anonymous: false, closesAt } }).expect(201);
    const { conversationId, message } = created.body;
    expect(message.poll).toMatchObject({ question: poll.question, totalVotes: 0, myVote: null, closesAt });
    const base = `/api/messages/${conversationId}`;
    const votePath = `${base}/items/${message.id}/poll/vote`;
    const vote = (person: Person, option: number) => api.put(votePath).set(auth(person)).send({ option });
    await vote("vera", 0).expect(404);
    await vote("boris", 9).expect(400);
    const emit = vi.spyOn(realtime, "emitToUsers");
    const first = await vote("boris", 1).expect(200);
    expect(emit).toHaveBeenCalledWith([ids.get("boris"), ids.get("alice")], "message:changed", { conversationId });
    expect(first.body).toMatchObject({ totalVotes: 1, myVote: 1, options: [
      { votes: 0, percent: 0 }, { votes: 1, percent: 100 }, { votes: 0, percent: 0 },
    ] });
    await vote("boris", 1).expect(200);
    await vote("alice", 0).expect(200);
    const voterPath = `${base}/items/${message.id}/poll/voters?option=1`;
    await api.get(voterPath).set(auth("vera")).expect(404);
    expect((await api.get(voterPath).set(auth("alice")).expect(200)).body.items.map((item: { id: string }) => item.id)).toEqual([ids.get("boris")]);
    const page = await api.get(base).set(auth("boris")).expect(200);
    expect(page.body.items[0].poll).toMatchObject({ totalVotes: 2, myVote: 1, options: [
      { votes: 1, percent: 50 }, { votes: 1, percent: 50 }, { votes: 0, percent: 0 },
    ] });
    const list = await api.get("/api/messages").set(auth("boris")).expect(200);
    expect(list.body[0].lastMessage.text).toBe(`Опрос: ${poll.question}`);
    const createdAgain = await api.post(`${base}/poll`).set(auth("alice")).send({ text: "сообщение", poll }).expect(201);
    const item = `${base}/items/${createdAgain.body.id}`;
    await api.patch(item).set(auth("alice")).send({ text: "" }).expect(204);
    const history = await api.get(base).set(auth("alice")).expect(200);
    expect(history.body.items[1]).toMatchObject({ text: "", poll: { question: poll.question, totalVotes: 0 } });
    await api.delete(`${base}/items/${message.id}`).set(auth("alice")).expect(204);
    await vote("boris", 0).expect(404);
    expect(await PollVote.countDocuments({ kind: "message", target: message.id })).toBe(0);
  });

  it("blocks personal interactions symmetrically and preserves group and third-party interactions", async () => {
    const alice = ids.get("alice")!, boris = ids.get("boris")!;
    await Follow.create([{ follower: alice, following: boris }, { follower: boris, following: alice }]);
    const created = await api.post("/api/messages/with/boris").set(auth("alice")).send({ text: "История" }).expect(201);
    const convo = created.body.conversationId;
    const aPost = (await api.post("/api/posts/poll").set(auth("alice")).send({ content: "", poll }).expect(201)).body.id;
    const bPost = (await api.post("/api/posts").set(auth("boris")).send({ content: "Личное" }).expect(201)).body.id;
    const third = (await api.post("/api/posts").set(auth("vera")).send({ content: "Общее" }).expect(201)).body.id;
    const group = await Community.create({ slug: "poll_group", name: "Опросы", creator: alice, memberCount: 1 });
    await api.post("/api/communities/poll_group/join").set(auth("boris")).expect(204);
    const groupPost = (await api.post("/api/posts/poll").set(auth("alice")).send({ content: "", community: group.slug, poll }).expect(201)).body.id;
    await api.put("/api/users/boris/block").set(auth("alice")).expect(200);
    expect(await Follow.countDocuments({ follower: { $in: [alice, boris] }, following: { $in: [alice, boris] } })).toBe(0);
    expect((await api.get("/api/users/me/blocks").set(auth("alice")).expect(200)).body.items[0].id).toBe(boris);
    expect((await api.get(`/api/messages/${convo}`).set(auth("boris")).expect(200)).body.conversation.interactionDenied.kind).toBe("personalBlock");
    for (const [actor, recipient, post] of [["alice","boris",bPost],["boris","alice",aPost]] as const) {
      await api.post(`/api/messages/${convo}`).set(auth(actor)).send({ text: "Запрещено" }).expect(403);
      await api.post(`/api/messages/with/${recipient}`).set(auth(actor)).send({ text: "Запрещено" }).expect(403);
      await api.put(`/api/users/${recipient}/follow`).set(auth(actor)).expect(403);
      await api.get(`/api/posts/${post}`).set(auth(actor)).expect(200);
      await api.put(`/api/posts/${post}/like`).set(auth(actor)).expect(403);
      await api.post(`/api/posts/${post}/comments`).set(auth(actor)).send({ content: "Нет" }).expect(403);
      await api.post("/api/posts/reposts").set(auth(actor)).send({ source: { post } }).expect(403);
    }
    await api.put(`/api/posts/${aPost}/poll/vote`).set(auth("boris")).send({ option: 0 }).expect(403);
    await api.put(`/api/posts/${groupPost}/poll/vote`).set(auth("boris")).send({ option: 0 }).expect(200);
    await api.post(`/api/posts/${third}/comments`).set(auth("boris")).send({ content: "Да" }).expect(201);
    await api.post(`/api/posts/${groupPost}/comments`).set(auth("boris")).send({ content: "Да" }).expect(201);
    await api.put("/api/users/alice/block").set(auth("boris")).expect(200);
    await api.delete("/api/users/boris/block").set(auth("alice")).expect(200);
    await api.post(`/api/messages/${convo}`).set(auth("alice")).send({ text: "Всё ещё запрещено" }).expect(403);
    await api.delete("/api/users/alice/block").set(auth("boris")).expect(200);
    await api.post(`/api/messages/${convo}`).set(auth("alice")).send({ text: "Снова доступно" }).expect(201);
    expect(await Follow.countDocuments({ follower: { $in: [alice, boris] }, following: { $in: [alice, boris] } })).toBe(0);
    await Promise.all([api.put("/api/users/boris/block").set(auth("alice")).expect(200), api.put("/api/users/alice/follow").set(auth("boris"))]);
    expect(await Follow.countDocuments({ follower: { $in: [alice, boris] }, following: { $in: [alice, boris] } })).toBe(0);
    await api.delete("/api/users/boris/block").set(auth("alice")).expect(200);
  });

  it("enforces scoped bans, optional reason, delegation and repeat membership", async () => {
    const alice = ids.get("alice")!, boris = ids.get("boris")!, vera = ids.get("vera")!;
    const group = await Community.create({ slug: "ban_group", name: "Баны", creator: alice, memberCount: 1 });
    const base = "/api/communities/ban_group";
    await api.post(base+"/join").set(auth("boris")).expect(204);
    await api.post(base+"/join").set(auth("vera")).expect(204);
    await api.put(base+`/members/${vera}/role`).set(auth("alice")).send({ role: "editor" }).expect(204);
    const post = (await api.post("/api/posts/poll").set(auth("alice")).send({ content: "", community: group.slug, poll }).expect(201)).body.id;
    await api.put(base+`/bans/${boris}`).set(auth("vera")).send({}).expect(403);
    await api.put(base+"/permissions").set(auth("alice")).send({ publish: "member", managePosts: "member", editAppearance: "admin", manageBans: "editor" }).expect(200);
    await api.put(base+`/bans/${alice}`).set(auth("vera")).send({}).expect(403);
    await api.put(base+`/bans/${boris}`).set(auth("vera")).send({ reason: "Спам", until: null }).expect(204);
    expect(await Membership.exists({ community: group._id, user: boris })).toBeNull();
    expect((await api.get(base+"/bans").set(auth("vera")).expect(200)).body.items[0]).toMatchObject({ reason: "Спам", until: null, user: { id: boris } });
    expect((await api.post(base+"/join").set(auth("boris")).expect(403)).body.interactionDenied).toMatchObject({ kind: "communityBan", reason: "Спам" });
    await api.get(`/api/posts/${post}`).set(auth("boris")).expect(200);
    await api.put(`/api/posts/${post}/like`).set(auth("boris")).expect(403);
    await api.put(`/api/posts/${post}/poll/vote`).set(auth("boris")).send({ option: 0 }).expect(403);
    await api.post(`/api/posts/${post}/comments`).set(auth("boris")).send({ content: "Нет" }).expect(403);
    await api.post("/api/posts").set(auth("boris")).send({ content: "Да" }).expect(201);
    await api.delete(base+`/bans/${boris}`).set(auth("vera")).expect(204);
    expect(await Membership.exists({ community: group._id, user: boris })).toBeNull();
    await api.post(base+"/join").set(auth("boris")).expect(204);
    await api.put(`/api/posts/${post}/poll/vote`).set(auth("boris")).send({ option: 0 }).expect(200);
    await api.put(base+`/bans/${boris}`).set(auth("alice")).send({ until: new Date(Date.now()+60000).toISOString() }).expect(204);
    const { CommunityBan } = await import("../models/InteractionBlock.js");
    await CommunityBan.updateOne({ community: group._id, user: boris }, { $set: { until: new Date(Date.now()-1000) } });
    await api.post(base+"/join").set(auth("boris")).expect(204);
    await api.delete(base+`/bans/${boris}`).set(auth("alice")).expect(204);
    expect(await Membership.exists({ community: group._id, user: boris })).not.toBeNull();
  });

  it("keeps identical answer texts separate by index in posts and messages", async () => {
    const input = { ...poll, options: ["Да", "Да", "да"], anonymous: false, multiple: true };
    const created = await api.post("/api/posts/poll").set(auth("alice")).send({ content: "", poll: input }).expect(201);
    const path = "/api/posts/" + created.body.id + "/poll";
    await api.put(path + "/vote").set(auth("boris")).send({ options: [0, 1] }).expect(200);
    const vote = await api.put(path + "/vote").set(auth("vera")).send({ options: [1] }).expect(200);
    expect(vote.body).toMatchObject({ totalVotes: 2, options: [
      { text: "Да", votes: 1, percent: 50 }, { text: "Да", votes: 2, percent: 100 }, { text: "да", votes: 0, percent: 0 },
    ] });
    expect((await api.get(path + "/voters?option=0").set(auth("alice")).expect(200)).body.items).toMatchObject([{ id: ids.get("boris") }]);
    expect((await api.get(path + "/voters?option=1").set(auth("alice")).expect(200)).body.items).toHaveLength(2);
    const message = await api.post("/api/messages/with/vera/poll").set(auth("alice")).send({ poll: input }).expect(201);
    expect(message.body.message.poll.options.map((option: { text: string }) => option.text)).toEqual(input.options);
    const messagePath = "/api/messages/" + message.body.conversationId + "/items/" + message.body.message.id + "/poll/vote";
    const messageVote = await api.put(messagePath).set(auth("vera")).send({ options: [1] }).expect(200);
    expect(messageVote.body.options).toMatchObject([{ votes: 0 }, { votes: 1 }, { votes: 0 }]);
  });
});
