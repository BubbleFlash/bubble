import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { expireFeedSnapshots } from "../lib/tabQueries";
import type { ProfileDTO } from "@commune/shared";
export async function refreshInteractionQueries(qc: QueryClient, { deferFeed = false } = {}) {
  expireFeedSnapshots(qc);
  await Promise.all(["profile", "friends", "friends-list", "friends-access", "relationships", "blocked-users", "community", "communities", "community-people", "community-bans", "feed", "post", "search", "thread", "conversations", "unread-count", "notifications", "unread-messages"]
    .map(key => qc.invalidateQueries({
      queryKey: [key],
      refetchType: key === "feed" && deferFeed ? "none" : "active",
    })));
}
export function usePersonalBlock(username: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (block: boolean) => api<ProfileDTO>(`/users/${encodeURIComponent(username)}/block`, { method: block ? "PUT" : "DELETE" }),
    onSuccess: () => refreshInteractionQueries(qc),
  });
}
