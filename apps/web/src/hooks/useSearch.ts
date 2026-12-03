import { useInfiniteQuery } from "@tanstack/react-query";
import type { Page, PostDTO, UserSummaryDTO } from "@commune/shared";
import { api, withQuery } from "../lib/api";

// Each search navigation starts at page one. The server's cursor is a page number.
const searchCacheTime = 60_000;

export function useSearchPosts(q: string, navigationKey: string, active: boolean) {
  return useInfiniteQuery({
    queryKey: ["search", "posts", q, navigationKey],
    enabled: active && q.length >= 2,
    gcTime: searchCacheTime,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      api<Page<PostDTO>>(withQuery("/search/posts", { q, page: pageParam }), { signal }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export function useSearchUsers(q: string, navigationKey: string, active: boolean) {
  return useInfiniteQuery({
    queryKey: ["search", "users", q, navigationKey],
    enabled: active && q.length >= 2,
    gcTime: searchCacheTime,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      api<Page<UserSummaryDTO>>(withQuery("/search/users", { q, page: pageParam }), { signal }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}
