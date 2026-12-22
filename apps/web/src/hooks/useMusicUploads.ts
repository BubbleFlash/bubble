import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { MusicUploadJob } from "@commune/shared";
import { api } from "../lib/api";

export function refreshMusicLibraries(queryClient: QueryClient) {
  return Promise.all(["music", "profile-music", "music-picker"].map(key => queryClient.invalidateQueries({ queryKey: [key] })));
}

export function useMusicUploads(userId: string | undefined, enabled: boolean) {
  const queryClient = useQueryClient();
  const uploadsKey = ["music-uploads", userId] as const;
  return useQuery({
    queryKey: uploadsKey,
    enabled: Boolean(userId) && enabled,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
    queryFn: async ({ signal, queryKey }) => {
      const jobs = await api<MusicUploadJob[]>("/music/uploads", { signal });
      const previous = queryClient.getQueryData<MusicUploadJob[]>(queryKey);
      if (previous?.some(job => job.stage !== "failed" && !jobs.some(next => next.id === job.id))) {
        await refreshMusicLibraries(queryClient);
      }
      return jobs;
    },
    refetchInterval: ({ state }) => {
      const jobs = state.data ?? [];
      if (jobs.some(job => job.stage === "downloading" || job.stage === "inspecting" || job.stage === "converting" || job.stage === "validating" || job.stage === "saving")) return 1000;
      if (jobs.some(job => job.stage === "queued")) return 2000;
      return jobs.some(job => job.stage === "retrying" || job.stage === "delayed") ? 5000 : false;
    },
  });
}
