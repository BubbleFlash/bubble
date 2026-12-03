import { useMutation, useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import type { CommentDTO, CommentReactionDTO } from "@commune/shared";
import { api, ApiError, withQuery } from "../lib/api";
import { assertSessionGeneration, sessionGeneration } from "../lib/browserSession";
import { useAuth } from "../store/auth";

type Pages = InfiniteData<CommentDTO[]>;
type Pending = { confirmed: CommentReactionDTO; desired: boolean; revision: number; needsRefresh?: boolean };
const pending = new Map<string, Pending>();

function asLiked(reaction: CommentReactionDTO, likedByMe: boolean): CommentReactionDTO {
  const likeCount = Math.max(0, reaction.likeCount + Number(likedByMe) - Number(reaction.likedByMe));
  return { likedByMe, likeCount };
}

function patchReaction(qc: QueryClient, postId: string, id: string, reaction: CommentReactionDTO) {
  for (const [key, data] of qc.getQueriesData<Pages>({ queryKey: ["comments", postId] })) {
    if (!data) continue;
    let changed = false;
    const pages = data.pages.map(page => {
      const index = page.findIndex(comment => comment.id === id);
      if (index < 0) return page;
      const comment = page[index]!;
      if (comment.likedByMe === reaction.likedByMe && comment.likeCount === reaction.likeCount) return page;
      changed = true;
      const items = page.slice();
      items[index] = { ...comment, ...reaction };
      return items;
    });
    if (changed) qc.setQueryData(key, { ...data, pages });
  }
}

/** Keep the visible intent while writes for this comment are serialized. */
export function useCommentLike(comment: CommentDTO) {
  const qc = useQueryClient();
  const { user, isCurrentAccount } = useAuth();
  const { id, postId } = comment;
  const account = user?.id;
  const generation = sessionGeneration();
  const key = JSON.stringify(["comment-like", generation, account, postId, id]);
  const queryKey = ["comments", postId];
  const current = () => Boolean(account && isCurrentAccount(account) && sessionGeneration() === generation);
  const cancelRead = () => qc.cancelQueries({
    queryKey,
    fetchStatus: "fetching",
    predicate: query => (query.state.data as Pages | undefined)?.pages.some(page => page.some(item => item.id === id)) ?? false,
  });
  const mutation = useMutation({
    scope: { id: key },
    networkMode: "always",
    retry: false,
    mutationFn: ({ liked }: { liked: boolean; state: Pending; revision: number }) => {
      assertSessionGeneration(generation);
      if (!current()) throw new Error("Сеанс изменился");
      return api<CommentReactionDTO | undefined>(`/posts/${postId}/comments/${id}/like?reaction=1`, {
        method: liked ? "PUT" : "DELETE",
      });
    },
    onSuccess: (saved, { state, liked }) => {
      if (!current()) return;
      // Older API builds confirm the write with 204.
      state.confirmed = saved ?? asLiked(state.confirmed, liked);
      state.needsRefresh = false;
      if (pending.get(key) === state)
        patchReaction(qc, postId, id, asLiked(state.confirmed, state.desired));
    },
    onError: async (error, { state }) => {
      if (!current() || (error instanceof ApiError && error.status >= 400 && error.status < 500)) return;
      // The write may have succeeded before the connection was lost.
      try {
        const rows = await api<CommentDTO[]>(withQuery(`/posts/${postId}/comments`, { comment: id }), {
          signal: AbortSignal.timeout(10_000),
        });
        if (!current()) return;
        const saved = rows.find(row => row.id === id);
        if (saved) {
          state.confirmed = { likedByMe: saved.likedByMe, likeCount: saved.likeCount };
          state.needsRefresh = false;
          patchReaction(qc, postId, id, asLiked(state.confirmed, state.desired));
        } else state.needsRefresh = true;
      } catch {
        state.needsRefresh = true;
      }
    },
    onSettled: async (_data, _error, { state, revision }) => {
      if (state.revision !== revision) return;
      if (current()) await cancelRead();
      if (state.revision !== revision) return;
      if (pending.get(key) === state) pending.delete(key);
      if (!current()) return;
      patchReaction(qc, postId, id, state.confirmed);
      if (state.needsRefresh) void qc.invalidateQueries({ queryKey, refetchType: "none" });
    },
  });
  const toggle = () => {
    if (!current()) return;
    const state = pending.get(key) ?? {
      confirmed: { likedByMe: comment.likedByMe, likeCount: comment.likeCount },
      desired: comment.likedByMe,
      revision: 0,
    };
    state.desired = !state.desired;
    state.revision++;
    pending.set(key, state);
    void cancelRead();
    patchReaction(qc, postId, id, asLiked(state.confirmed, state.desired));
    mutation.mutate({ liked: state.desired, state, revision: state.revision });
  };
  const state = pending.get(key);
  return { toggle, error: mutation.error, reaction: state ? asLiked(state.confirmed, state.desired) : comment };
}
