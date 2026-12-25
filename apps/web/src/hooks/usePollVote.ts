import { useMutation, useQueryClient, type InfiniteData, type Query, type QueryClient } from "@tanstack/react-query";
import type { MessageDTO, Page, PollDTO, PostDTO, RepostPreviewDTO } from "@commune/shared";
import { api } from "../lib/api";
import { assertSessionGeneration, sessionGeneration } from "../lib/browserSession";
import { expireFeedSnapshots } from "../lib/tabQueries";
import { useAuth } from "../store/auth";
import type { ThreadPage } from "./useMessages";

export type PollTarget = { kind: "post"; id: string } | { kind: "message"; id: string; conversationId: string };

function patchPreview(preview: RepostPreviewDTO | undefined, id: string, poll: PollDTO): RepostPreviewDTO | undefined {
  if (preview?.kind !== "post") return preview;
  if (preview.postId === id && preview.poll) return { ...preview, poll };
  const nested = patchPreview(preview.repost, id, poll);
  return nested === preview.repost ? preview : { ...preview, repost: nested };
}

function patchPost(post: PostDTO, id: string, poll: PollDTO) {
  const repost = patchPreview(post.repost, id, poll);
  if (post.id === id && post.poll) return { ...post, poll, repost };
  return repost === post.repost ? post : { ...post, repost };
}

function patchMessage(message: MessageDTO, target: PollTarget, poll: PollDTO) {
  if (target.kind === "message") return message.id === target.id && message.poll ? { ...message, poll } : message;
  const repost = patchPreview(message.repost, target.id, poll);
  return repost === message.repost ? message : { ...message, repost };
}

function patchPages<T, P extends { items: T[] }>(data: InfiniteData<P> | undefined, patch: (row: T) => T) {
  if (!data) return data;
  let changed = false;
  const pages = data.pages.map((page) => {
    const items = page.items.map(patch);
    if (items.every((item, index) => item === page.items[index])) return page;
    changed = true;
    return { ...page, items };
  });
  return changed ? { ...data, pages } : data;
}

function containsPoll(preview: RepostPreviewDTO | undefined, id: string): boolean {
  return preview?.kind === "post" && (preview.postId === id && Boolean(preview.poll) || containsPoll(preview.repost, id));
}

function relevant(query: Query, target: PollTarget) {
  const [key, section] = query.queryKey;
  if (target.kind === "message") return key === "thread" && section === target.conversationId;
  const data = query.state.data;
  const hasPoll = (post: PostDTO) => post.id === target.id || containsPoll(post.repost, target.id);
  if (key === "post") return section === target.id || Boolean(data && hasPoll(data as PostDTO));
  if (key === "thread") return Boolean((data as InfiniteData<ThreadPage> | undefined)?.pages.some((page) =>
    page.items.some((message) => containsPoll(message.repost, target.id))));
  if (key === "feed" || key === "search" && section === "posts") {
    return Boolean((data as InfiniteData<Page<PostDTO>> | undefined)?.pages.some((page) => page.items.some(hasPoll)));
  }
  return false;
}

export function invalidatePostPoll(qc: QueryClient, postId: string) {
  const target: PollTarget = { kind: "post", id: postId };
  expireFeedSnapshots(qc);
  void qc.invalidateQueries({ predicate: query => relevant(query, target), refetchType: document.visibilityState === "visible" ? "active" : "none" });
  void qc.invalidateQueries({ queryKey: ["poll-voters", pollPath(target)] });
}

function updateCache(qc: QueryClient, target: PollTarget, poll: PollDTO) {
  for (const [key, data] of qc.getQueriesData({ predicate: (query) => relevant(query, target) })) {
    if (!data) continue;
    const updated = key[0] === "thread"
      ? patchPages<MessageDTO, ThreadPage>(data as InfiniteData<ThreadPage>, (message) => patchMessage(message, target, poll))
      : key[0] === "post" ? patchPost(data as PostDTO, target.id, poll)
        : patchPages<PostDTO, Page<PostDTO>>(data as InfiniteData<Page<PostDTO>>, (post) => patchPost(post, target.id, poll));
    if (updated !== data) qc.setQueryData(key, updated, { updatedAt: qc.getQueryState(key)?.dataUpdatedAt });
  }
  if (target.kind === "post") expireFeedSnapshots(qc);
}

export function pollPath(target: PollTarget) { return target.kind === "post" ? `/posts/${target.id}/poll` : `/messages/${target.conversationId}/items/${target.id}/poll`; }

export function usePollVote(target: PollTarget) {
  const qc = useQueryClient();
  const { user, isCurrentAccount } = useAuth();
  const account = user?.id ?? "";
  const generation = sessionGeneration();
  const current = () => isCurrentAccount(account) && sessionGeneration() === generation;
  const path = pollPath(target);
  const filters = { predicate: (query: Query) => relevant(query, target) };
  return useMutation({
    scope: { id: `poll:${account}:${path}` },
    retry: false,
    mutationFn: (action: { options: number[] } | "cancel" | "close") => {
      assertSessionGeneration(generation);
      if (!current()) throw new Error("Сеанс изменился");
      return action === "close" ? api<PollDTO>(path, { method: "PATCH" }) : action === "cancel" ? api<PollDTO>(path + "/vote", { method: "DELETE" }) : api<PollDTO>(path + "/vote", { method: "PUT", body: action });
    },
    onSuccess: async (poll) => {
      if (!current()) return;
      await qc.cancelQueries({ predicate: (query) => relevant(query, target) && query.state.data !== undefined });
      if (current()) {
        updateCache(qc, target, poll);
        void qc.invalidateQueries({ queryKey: ["poll-voters", path] });
        void qc.invalidateQueries({ predicate: (query) => relevant(query, target) && query.state.data === undefined });
      }
    },
    onError: () => { if (current()) void qc.invalidateQueries(filters); },
  });
}
