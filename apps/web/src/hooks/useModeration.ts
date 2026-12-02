import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CreateReportInput,
  CommentReportDTO,
  Page,
  ReportDTO,
  ReportStatus,
  ResolveReportInput,
} from "@commune/shared";
import { api, withQuery } from "../lib/api";
import { useAuth } from "../store/auth";

export type OwnModerationNotices = {
  warnings: Array<{ _id: string; reason: string; time: string }>;
  publishing: { reason: string; until: string | null } | null;
};

export const ownModerationNoticesKey = (userId?: string) => ["own-moderation-notices", userId];

export function useOwnModerationNotices(poll = false) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ownModerationNoticesKey(user?.id),
    queryFn: ({ signal }) => api<OwnModerationNotices>("/moderation/notices", { signal }),
    enabled: Boolean(user),
    refetchInterval: poll ? 30_000 : false,
    retry: false,
  });
}

export function useReportPost(postId: string) {
  return useMutation({
    mutationFn: (input: CreateReportInput) =>
      api<{ ok: true }>(`/posts/${postId}/report`, { method: "POST", body: input }),
  });
}

export function useReportComment(postId: string, commentId: string) {
  return useMutation({
    mutationFn: (input: CreateReportInput) =>
      api<{ ok: true }>(`/posts/${postId}/comments/${commentId}/report`, { method: "POST", body: input }),
  });
}

export function useAdminCommentReports(status: ReportStatus) {
  return useInfiniteQuery({
    queryKey: ["admin-comment-reports", status],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => api<Page<CommentReportDTO>>(withQuery("/admin/comment-reports", { status, cursor: pageParam })),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export function useDismissCommentReport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/admin/comment-reports/${id}/dismiss`, { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin-comment-reports"] }),
  });
}

export function useAdminReports(status: ReportStatus) {
  return useInfiniteQuery({
    queryKey: ["admin-reports", status],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<Page<ReportDTO>>(withQuery("/admin/reports", { status, cursor: pageParam })),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

/** Moderation changes posts, profiles and the queue, so refresh all of them. */
function useRefreshAfterModeration() {
  const qc = useQueryClient();
  return () => {
    for (const key of ["admin-reports", "feed", "post", "comments", "profile", "friends-access", "friends-list"]) {
      void qc.invalidateQueries({ queryKey: [key] });
    }
  };
}

export function useDismissReport() {
  const refresh = useRefreshAfterModeration();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/admin/reports/${id}/dismiss`, { method: "POST" }),
    onSuccess: refresh,
  });
}

export function useResolveReport() {
  const refresh = useRefreshAfterModeration();
  return useMutation({
    mutationFn: ({ id, action }: { id: string } & ResolveReportInput) =>
      api<void>(`/admin/reports/${id}/resolve`, { method: "POST", body: { action } }),
    onSuccess: refresh,
  });
}

export function useBanUser(username: string) {
  const refresh = useRefreshAfterModeration();
  return useMutation({
    mutationFn: (removePosts: boolean) =>
      api<void>(`/admin/users/${encodeURIComponent(username)}/ban`, {
        method: "POST",
        body: { removePosts },
      }),
    onSuccess: refresh,
  });
}

export function useUnbanUser(username: string) {
  const refresh = useRefreshAfterModeration();
  return useMutation({
    mutationFn: () =>
      api<void>(`/admin/users/${encodeURIComponent(username)}/unban`, { method: "POST" }),
    onSuccess: refresh,
  });
}
