import { useQuery } from "@tanstack/react-query";
import type { GameCatalogResponse } from "@commune/shared";
import { api } from "./api";

export const gameCatalogKey = ["games"] as const;

export function useGameCatalog() {
  return useQuery({
    queryKey: gameCatalogKey,
    queryFn: ({ signal }) => api<GameCatalogResponse>("/games", { signal }),
  });
}
