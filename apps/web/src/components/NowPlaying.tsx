import { useEffect, useState } from "react";
import { watchPlayback, useRealtime } from "../lib/realtime";
import { useMusicPlayer } from "../store/music";
import type { MusicTrackDTO } from "@commune/shared";
import ScrollingTrackTitle from "./ScrollingTrackTitle";

export function NowPlaying({ ownerId, hover = false }: { ownerId: string; hover?: boolean }) {
  const connected = useRealtime(state => state.connected);
  const [track, setTrack] = useState<MusicTrackDTO | null>(null);
  const { playTrack } = useMusicPlayer();
  useEffect(() => {
    setTrack(null);
    if (connected) return watchPlayback(ownerId, setTrack, hover);
  }, [connected, ownerId, hover]);
  if (!connected || !track) return null;
  const name = track.artist + " — " + track.title;
  return <button type="button" className="profile-playing" title={name}
    aria-label={"Сейчас играет: " + name + ". Воспроизвести"}
    onClick={() => void playTrack(track, [track], "playing:" + ownerId)}>
    <span className="profile-playing__wave" aria-hidden="true"><i /><i /><i /><i /><i /></span>
    <span className="profile-playing__name"><ScrollingTrackTitle name={name} /></span>
  </button>;
}
