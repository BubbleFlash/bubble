import { useRef, useState, type KeyboardEvent } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { MusicTrackDTO, MusicUploadJob } from "@commune/shared";
import { api, withQuery } from "../lib/api";
import MusicTrackList from "../components/MusicTrackList";
import MusicUploadDialog, { MusicProcessingCard } from "../components/MusicUploadDialog";
import { useAuth } from "../store/auth";
import { useMusicUploads } from "../hooks/useMusicUploads";
import { useLoadMoreOnVisible } from "../hooks/useInfiniteScroll";
type MusicScope = "all" | "mine";

const MUSIC_TABS = [
  { scope: "mine", label: "Моя библиотека" },
  { scope: "all", label: "Вся музыка" },
] as const;

export default function MusicPage() {
  const { user } = useAuth();
  const [scope, setScope] = useState<MusicScope>("mine");
  const [search, setSearch] = useState("");
  const [upload, setUpload] = useState<{ retry?: MusicUploadJob; userId: string }>();
  const tabRefs = useRef<Partial<Record<MusicScope, HTMLButtonElement>>>({});
  const startUpload = (retry?: MusicUploadJob) => { if (user) setUpload({ retry, userId: user.id }); };

  const tracksQuery = useInfiniteQuery({
    queryKey: ["music", scope, search, user?.id],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      api<{ tracks: MusicTrackDTO[]; nextCursor: string | null }>(
        withQuery("/music/picker", {
          scope,
          q: search.trim() || undefined,
          cursor: pageParam,
        }), { signal },
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    refetchOnMount: "always",
  });
  const uploadsQuery = useMusicUploads(user?.id, scope === "mine");
  const uploads = (uploadsQuery.data ?? []).filter(job =>
    !search.trim() || `${job.title} ${job.artist}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  const sentinel = useLoadMoreOnVisible(() => void tracksQuery.fetchNextPage({ cancelRefetch: false }), Boolean(tracksQuery.hasNextPage && !tracksQuery.isFetching && !tracksQuery.isError));

  const tracks = [...new Map((tracksQuery.data?.pages ?? []).flatMap((page) => page.tracks).map((track) => [track.id, track])).values()];

  function handleTabKey(event: KeyboardEvent<HTMLButtonElement>, currentScope: MusicScope) {
    let nextScope: MusicScope;
    switch (event.key) {
      case "ArrowLeft":
      case "ArrowRight":
        { const index = MUSIC_TABS.findIndex((tab) => tab.scope === currentScope);
          nextScope = MUSIC_TABS[(index + (event.key === "ArrowRight" ? 1 : MUSIC_TABS.length - 1)) % MUSIC_TABS.length]!.scope; }
        break;
      case "Home":
        nextScope = "mine";
        break;
      case "End":
        nextScope = "all";
        break;
      default:
        return;
    }

    event.preventDefault();
    setScope(nextScope);
    tabRefs.current[nextScope]?.focus();
  }

  return (
    <section className="music-page">
      <h1 className="search-title">Музыка</h1>

      <div className="music-page__toolbar">
        <input
          className="input music-page__search"
          type="search"
          aria-label="Поиск по названию или исполнителю"
          placeholder="Поиск по названию или исполнителю"
          value={search}
          maxLength={100}
          onChange={(event) => setSearch(event.target.value)}
        />
        <button
          type="button"
          className="aero-button"
          aria-haspopup="dialog"
          onClick={() => startUpload()}
        >
          Загрузить музыку
        </button>
      </div>

      <div className="tabs feed-tabs music-page__tabs" role="tablist" aria-label="Раздел музыки">
        {MUSIC_TABS.map(({ scope: tabScope, label }) => (
          <button
            key={tabScope}
            ref={(button) => {
              tabRefs.current[tabScope] = button ?? undefined;
            }}
            id={`music-tab-${tabScope}`}
            type="button"
            role="tab"
            aria-selected={scope === tabScope}
            aria-controls={`music-panel-${tabScope}`}
            tabIndex={scope === tabScope ? 0 : -1}
            className={scope === tabScope ? "tab active" : "tab"}
            aria-label={label}
            onClick={() => setScope(tabScope)}
            onKeyDown={(event) => handleTabKey(event, tabScope)}
          >
            {label}
          </button>
        ))}
      </div>

      {upload && upload.userId === user?.id && <MusicUploadDialog retry={upload.retry} onClose={() => setUpload(undefined)} onUploaded={() => {
        setScope("mine");
        setSearch("");
        setUpload(undefined);
      }} />}

      {MUSIC_TABS.map(({ scope: tabScope }) => (
        <div
          key={tabScope}
          id={`music-panel-${tabScope}`}
          role="tabpanel"
          aria-labelledby={`music-tab-${tabScope}`}
          hidden={scope !== tabScope}
          tabIndex={0}
        >
          {scope === tabScope && (
            <section className="music-page__list">
              <h2>{scope === "all" ? "Каталог" : "Моя библиотека"}</h2>

              {tracksQuery.isLoading && <p className="muted center">Загрузка музыки...</p>}

              {tracksQuery.isError && (
                <p className="error center" role="alert">
                  {tracksQuery.error.message}
                </p>
              )}

              {scope === "mine" && uploads.map(job => <MusicProcessingCard key={job.id} job={job} retry={startUpload} />)}
              {scope === "mine" && uploadsQuery.isError && (
                <p role="alert" className="aero-error">Не удалось получить статус загрузок. <button type="button" className="link-btn" onClick={() => void uploadsQuery.refetch()}>Проверить снова</button></p>
              )}
              {tracksQuery.isSuccess && tracks.length === 0 && (scope !== "mine" || uploads.length === 0) && (
                <p className="muted center">
                  {scope === "mine" ? "В библиотеке пока нет музыки." : "Ничего не найдено."}
                </p>
              )}

              <MusicTrackList tracks={tracks} source={`music:${user?.id}:${scope}`} />
              {tracksQuery.hasNextPage && <div ref={sentinel} aria-hidden="true" />}
              {tracksQuery.hasNextPage && <button className="btn btn-ghost block" disabled={tracksQuery.isFetching} onClick={() => void tracksQuery.fetchNextPage()}>{tracksQuery.isFetchingNextPage ? "Загрузка…" : "Загрузить ещё"}</button>}
            </section>
          )}
        </div>
      ))}
    </section>
  );
}
