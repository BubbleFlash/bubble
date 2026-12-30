import { NowPlaying } from "./NowPlaying";
import { useQuery } from "@tanstack/react-query";
import type { ProfileMusicResponse } from "@commune/shared";
import { Link } from "react-router-dom";
import { api, withQuery } from "../lib/api";
import type { MusicTrackDTO } from "@commune/shared";
import MusicTrackList from "./MusicTrackList";

export default function ProfileMusic({ username, viewerId, ownerId, isMe }: { ownerId: string; username: string; viewerId: string; isMe: boolean }) {
  const source = `profile-preview:${username.toLowerCase()}`;
  const library = useQuery({
    queryKey: ["profile-music", viewerId, username.toLowerCase(), "preview"],
    queryFn: ({ signal }) => api<ProfileMusicResponse>(`/users/${encodeURIComponent(username)}/music`, { signal }),
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
  });
  if (library.data?.status === "hidden") return null;
  const tracks = library.data?.status === "visible" ? library.data.tracks.slice(0, 3) : [];
  const loadQueue = async (signal: AbortSignal) => {
    const all: MusicTrackDTO[] = [];
    let cursor: string | undefined;
    do {
      const page = await api<ProfileMusicResponse>(withQuery(`/users/${encodeURIComponent(username)}/music`, { cursor }), { signal });
      if (page.status !== "visible") throw new Error("Music library is hidden");
      all.push(...page.tracks);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return [...new Map(all.map((track) => [track.id, track])).values()];
  };

  return <section className="card profile-music">
    <div className="profile-music__header"><h2>{library.data?.status === "visible" ? <Link to={isMe ? "/music" : `/u/${encodeURIComponent(username)}/music`} aria-label="Открыть музыку">Музыка</Link> : "Музыка"}</h2>
      {!library.isError && library.data?.status === "visible" && <NowPlaying ownerId={ownerId} />}</div>
    {library.isLoading && <p className="muted">Загрузка музыки...</p>}
    {library.isError && <p className="error" role="alert">Не удалось загрузить музыку. <button type="button" className="btn btn-ghost" onClick={() => void library.refetch()}>Повторить</button></p>}
    {!library.isError && library.data?.status === "visible" && tracks.length === 0 && <p className="muted">В библиотеке пока нет музыки. {isMe && <Link to="/music">Добавить музыку</Link>}</p>}
    {!library.isError && <div className="profile-music__list"><MusicTrackList tracks={tracks} source={source} loadQueue={loadQueue} /></div>}
  </section>;
}
