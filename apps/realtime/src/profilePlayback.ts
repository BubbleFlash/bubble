import type { Socket } from "socket.io";
import type { Membership } from "./membership.js";
import { TokenBucket } from "./limits.js";

interface Watch {
  socket: Socket;
  viewerId: string;
  ownerId: string;
  visible: boolean;
  revision: number;
}

const validId = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{24}$/.test(id);

// No playback history. Only the socket that started the latest track can clear it.
export function profilePlayback(api: Membership) {
  const active = new Map<string, { socket: Socket; trackId: string }>();
  const viewers = new Map<string, Set<Watch>>();

  async function deliver(watch: Watch) {
    const revision = ++watch.revision;
    const { ownerId, viewerId, socket } = watch;
    const current = active.get(ownerId);
    const track = current ? await api.profilePlayback(ownerId, viewerId, current.trackId) : null;
    if (revision !== watch.revision || !socket.connected) return;
    // A denied listener must not receive timing signals on starts or changes either.
    if (track || watch.visible) socket.emit("music:playing", { ownerId, track });
    watch.visible = Boolean(track);
  }

  function refresh(ownerId: string) {
    viewers.get(ownerId)?.forEach(watch => void deliver(watch));
  }

  function connect(socket: Socket, userId: string) {
    const watches = new Map<"profile" | "hover", Watch>();
    const changes = new TokenBucket(12, 3);
    const leave = (slot: "profile" | "hover") => {
      const watch = watches.get(slot);
      if (!watch) return;
      watch.revision++;
      const group = viewers.get(watch.ownerId);
      group?.delete(watch);
      if (!group?.size) viewers.delete(watch.ownerId);
      watches.delete(slot);
    };
    const stop = () => {
      if (active.get(userId)?.socket !== socket) return;
      active.delete(userId);
      refresh(userId);
    };
    socket.on("music:watch", (ownerId: unknown, source?: unknown) => {
      const slot = source === "hover" ? "hover" : "profile";
      leave(slot);
      if (!validId(ownerId) || !changes.take()) return;
      const watch = { socket, viewerId: userId, ownerId, visible: false, revision: 0 };
      watches.set(slot, watch);
      const group = viewers.get(ownerId) ?? new Set<Watch>();
      viewers.set(ownerId, group);
      group.add(watch);
      void deliver(watch);
    });
    socket.on("music:playback", (trackId: unknown) => {
      if (trackId === null) return stop();
      if (!validId(trackId) || !changes.take()) return;
      active.set(userId, { socket, trackId });
      refresh(userId);
    });
    socket.on("disconnect", () => { leave("profile"); leave("hover"); stop(); });
    // Recover a missed privacy notification or transient API failure for an active track.
    return () => watches.forEach(watch => {
      if (active.has(watch.ownerId)) void deliver(watch);
    });
  }
  return { connect, refresh };
}
