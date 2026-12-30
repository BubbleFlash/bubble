import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";
import type { CommentDTO, CreatedCommentDTO, CreateCommentInput, CreatePostInput, Page, PostDTO, UpdateCommunityPostInput } from "@commune/shared";
import { COMMENTS_PAGE_SIZE } from "@commune/shared";
import { api, ApiError, withQuery } from "../lib/api";
import { ownModerationNoticesKey, type OwnModerationNotices } from "./useModeration";
import { expireFeedSnapshots, readAcrossTabs, sharedStaleTime } from "../lib/tabQueries";
import { useAuth } from "../store/auth";
import { canRefreshFeed, refreshFeed } from "../lib/feedNavigation";

export type FeedType = "all" | "following";

export function useFeedPin(postId?: string) {
  const { user } = useAuth();
  const cache = useQueryClient();
  const canPin = user?.role === "admin" && Boolean(postId);
  const queryKey = ["global-feed-pin", user?.id];
  const pin = useQuery({
    queryKey,
    queryFn: ({ signal }) => api<{ postId: string | null }>("/admin/feed-pin", { signal }),
    enabled: canPin,
  });
  const pinned = pin.data?.postId === postId;
  const change = useMutation({
    mutationFn: (id: string) => api<void>(`/admin/feed-pin/${id}`, { method: pinned ? "DELETE" : "PUT" }),
    onSuccess: async () => {
      await Promise.all([cache.invalidateQueries({ queryKey, exact: true }), refreshFeed(cache, "all")]);
    },
  });
  return {
    canPin,
    pinned,
    label: pinned ? "Открепить из ленты «Все записи»" : "Закрепить в ленте «Все записи»",
    disabled: !pin.data || change.isPending,
    error: change.error?.message,
    toggle: () => { if (canPin && postId && pin.data && !change.isPending) change.mutate(postId); },
  };
}

export function useFeed(feed: FeedType = "all") {
  const { confirmed } = useAuth();
  const qc = useQueryClient();
  const key = ["feed", feed];
  return useInfiniteQuery({
    queryKey: key,
    enabled: confirmed,
    staleTime: () => sharedStaleTime(key, qc.getQueryState(key)?.dataUpdatedAt ?? 0, 30_000),
    refetchOnWindowFocus: canRefreshFeed,
    refetchOnReconnect: canRefreshFeed,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }): Promise<Page<PostDTO>> => {
      const read = () => api<Page<PostDTO>>(withQuery("/posts", { feed, cursor: pageParam }), { signal });
      return pageParam ? read() : readAcrossTabs(qc, key, 30_000, read, signal);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

function findPostInFeeds(qc: QueryClient, id: string): PostDTO | undefined {
  for (const [, data] of qc.getQueriesData<InfiniteData<Page<PostDTO>>>({ queryKey: ["feed"] })) {
    const hit = data?.pages.flatMap((p) => p.items).find((p) => p.id === id);
    if (hit) return hit;
  }
  return undefined;
}

export function usePost(id: string) {
  const qc = useQueryClient();
  return useQuery<PostDTO>({
    queryKey: ["post", id],
    // Opening a post you just saw in a feed shows it at once; the fresh copy loads behind it.
    placeholderData: () => findPostInFeeds(qc, id),
    queryFn: ({ signal }) => api<PostDTO>(`/posts/${id}`, { signal }),
  });
}

export function useComments(id: string, linkedCommentId?: string, enabled = true, remountable = false, drafting = false) {
  return useInfiniteQuery({
    queryKey: linkedCommentId ? ["comments", id, linkedCommentId] : ["comments", id],
    enabled,
    refetchOnMount: remountable ? false : "always",
    refetchOnWindowFocus: !drafting,
    refetchOnReconnect: !drafting,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }): Promise<CommentDTO[]> =>
      api<CommentDTO[]>(withQuery(`/posts/${id}/comments`, { before: pageParam, comment: pageParam ? undefined : linkedCommentId }), { signal }),
    getNextPageParam: (page: CommentDTO[]) => {
      if (page.length < COMMENTS_PAGE_SIZE) return undefined;
      return page.length > COMMENTS_PAGE_SIZE ? page.find((item) => item.id !== linkedCommentId)?.id : page[0]?.id;
    },
  });
}

export function useCreatePost() {
  const qc = useQueryClient();
  const { user } = useAuth();
  return useMutation({
    mutationFn: (input: CreatePostInput) => api<PostDTO>(input.poll ? "/posts/poll" : "/posts", { method: "POST", body: input }),
    // ["feed"] also covers community feeds, which are keyed ["feed", "community", slug].
    onSuccess: () => qc.invalidateQueries({ queryKey: ["feed"] }),
    onError: async (error) => {
      if (!user || !(error instanceof ApiError) || error.restriction?.kind !== "publishing") return;
      const { reason, until } = error.restriction;
      const queryKey = ownModerationNoticesKey(user.id);
      await qc.cancelQueries({ queryKey, exact: true });
      qc.setQueryData<OwnModerationNotices>(queryKey, (notices) => ({
        warnings: notices?.warnings ?? [],
        publishing: { reason, until },
      }));
    },
  });
}

export function useDeletePost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/posts/${id}`, { method: "DELETE" }),
    onSuccess: (_result, id) => {
      qc.removeQueries({ queryKey: ["post", id], exact: true });
      for (const key of [["feed"], ["post"], ["search", "posts"], ["public", "posts"], ["thread"]]) {
        void qc.invalidateQueries({ queryKey: key });
      }
    },
  });
}

export function useModeratePost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason, state }: { id: string; reason: string; state: "hidden" | "removed" }) =>
      api<void>(`/moderation/content/post/${id}`, { method: "POST", body: { state, reason } }),
    onSuccess: (_result, { id }) => {
      void qc.resetQueries({ queryKey: ["post", id], exact: true });
      for (const key of [["feed"], ["search", "posts"], ["public", "posts"], ["public", "post"], ["thread"], ["moderation"]]) {
        void qc.invalidateQueries({ queryKey: key });
      }
    },
  });
}

export function useUpdateCommunityPost(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateCommunityPostInput) => api<PostDTO>(`/posts/${id}`, { method: "PATCH", body: input }),
    onSuccess: (post) => {
      qc.setQueryData(["post", id], post);
      for (const key of [["feed"], ["post"], ["search", "posts"], ["public", "posts"], ["thread"]]) {
        void qc.invalidateQueries({ queryKey: key });
      }
    },
  });
}

export function useAddComment(postId: string) {
  const qc = useQueryClient();
  const { user, isCurrentAccount } = useAuth();
  return useMutation({
    mutationFn: (input: CreateCommentInput) =>
      api<CreatedCommentDTO>(`/posts/${postId}/comments`, { method: "POST", body: input }),
    onSuccess: (saved) => {
      if (!user || !isCurrentAccount(user.id)) return;
      void qc.invalidateQueries({ queryKey: ["comments", postId] });
      void qc.invalidateQueries({ queryKey: ["post", postId] });
      // Only the count changed. Refetching the whole infinite query reorders
      // already loaded pages if new posts arrived while the user was typing.
      type Feed = InfiniteData<Page<PostDTO>>;
      for (const [key, data] of qc.getQueriesData<Feed>({ queryKey: ["feed"] })) {
        if (!data) continue;
        let changed = false;
        const pages = data.pages.map(page => {
          const index = page.items.findIndex(post => post.id === postId);
          if (index < 0) return page;
          const post = page.items[index]!;
          const items = page.items.slice();
          items[index] = { ...post, commentCount: saved.postCommentCount ?? post.commentCount + 1 };
          changed = true;
          return { ...page, items };
        });
        if (changed) qc.setQueryData(key, { ...data, pages });
      }
      expireFeedSnapshots(qc);
    },
  });
}

export function useDeleteComment(postId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/posts/${postId}/comments/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      for (const key of [["comments", postId], ["post", postId], ["feed"], ["search", "posts"], ["public", "posts"]]) void qc.invalidateQueries({ queryKey: key });
    },
  });
}
