import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Server, type Socket } from "socket.io";
import { bearer, safeEqual, verifyToken } from "./auth.js";
import type { Config } from "./config.js";
import { TokenBucket } from "./limits.js";
import { log } from "./log.js";
import { profilePlayback } from "./profilePlayback.js";
import { Membership } from "./membership.js";

/** Events the API is allowed to push to users. Anything else is refused. */
const PUSHABLE_EVENTS = new Set(["music:privacy", "message:new", "message:read", "message:changed", "notification:new", "interaction:changed", "poll:changed"]);

const OBJECT_ID = /^[a-f0-9]{24}$/i;
const MAX_ACTIVE_LOOKUP = 50;
const MAX_BODY_BYTES = 10_000;
const MAX_ROOMS_PER_SOCKET = 20;
const MAX_TARGETS_PER_EMIT = 10;

const userRoom = (userId: string) => `user:${userId}`;
const convRoom = (conversationId: string) => `conv:${conversationId}`;
const presenceRoom = (userId: string) => `presence:${userId}`;

interface SocketData {
  userId: string;
  conversations: Map<string, string>;
}

type Ack = (result: { ok: boolean; online?: boolean; error?: string }) => void;

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("bad json"));
      }
    });
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body?: unknown) {
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
}

/**
 * The realtime service: Socket.IO for browsers, plus a small private HTTP interface the API uses
 * to push events. REST stays the source of truth for sending and saving messages; sockets only
 * deliver, so if this service is down the app keeps working (by polling).
 */
export function createRealtimeServer(config: Config, membership?: Membership) {
  const members = membership ?? new Membership(config.apiUrl, config.internalSecret);
  /** user id -> ids of their open sockets (a person can have several tabs and devices). */
  const playback = profilePlayback(members);
  const online = new Map<string, Set<string>>();
  /** user id -> ids of sockets whose tab is visible right now. Used to skip push notifications. */
  const visible = new Map<string, Set<string>>();
  function markVisible(userId: string, socketId: string, isVisible: boolean) {
    const set = visible.get(userId) ?? new Set<string>();
    if (isVisible) set.add(socketId);
    else set.delete(socketId);
    if (set.size === 0) visible.delete(userId);
    else visible.set(userId, set);
  }

  const httpServer = http.createServer((req, res) => {
    void handleHttp(req, res).catch((err: unknown) => {
      log("error", "HTTP handler failed", { err: String(err) });
      if (!res.headersSent) send(res, 500, { error: "Internal error" });
    });
  });

  const io = new Server(httpServer, {
    serveClient: false,
    cors: { origin: config.clientOrigin },
    transports: ["websocket", "polling"],
    maxHttpBufferSize: 10_000,
    pingInterval: 25_000,
    pingTimeout: 20_000,
    connectTimeout: 10_000,
    // Browsers must come from the web app. Requests without an Origin are not browsers; they
    // still need a valid token below.
    allowRequest: (req, cb) => {
      const origin = req.headers.origin;
      cb(null, !origin || origin === config.clientOrigin);
    },
  });

  // Engine.IO sends a generic 400 to the client. Keep the reason in the service log.
  const handshakeLog = new TokenBucket(10, 1 / 10);
  io.engine.on("connection_error", ({ req, code, context }) => {
    if (!handshakeLog.take()) return;
    const query = new URLSearchParams(req.url?.split("?", 2)[1]);
    const transport = query.get("transport");
    const reason = typeof context?.name === "string" && /^[A-Z_]{1,48}$/.test(context.name)
      ? context.name : undefined;
    const ray = req.headers["cf-ray"];
    log("warn", "Engine.IO handshake rejected", {
      code,
      reason,
      transport: transport === "websocket" || transport === "polling" ? transport : "other",
      upgradeHeader: req.headers.upgrade?.toLowerCase() === "websocket",
      connectionUpgrade: /(?:^|,)\s*upgrade\s*(?:,|$)/i.test(req.headers.connection ?? ""),
      cfRay: typeof ray === "string" && /^[a-f\d]{16}(?:-[A-Z]{3})?$/i.test(ray) ? ray : undefined,
    });
  });

  async function handleHttp(req: IncomingMessage, res: ServerResponse) {
    const path = (req.url ?? "/").split("?")[0];

    if (req.method === "GET" && (path === "/health" || path === "/")) {
      return send(res, 200, { status: "ok" });
    }

    if (
      req.method === "POST" &&
      (path === "/internal/emit" || path === "/internal/disconnect" || path === "/internal/active" || path === "/internal/online" || path === "/internal/online-count" || path === "/internal/online-list")
    ) {
      if (!safeEqual(bearer(req.headers.authorization), config.internalSecret)) {
        return send(res, 401, { error: "Unauthorized" });
      }
      let body: unknown;
      try {
        body = await readJson(req);
      } catch {
        return send(res, 400, { error: "Invalid body" });
      }
      const input = (typeof body === "object" && body !== null ? body : {}) as Record<
        string,
        unknown
      >;

      if (path === "/internal/online-count") return send(res, 200, { count: online.size });
      if (path === "/internal/online-list") return send(res, 200, { online: [...online.keys()] });

      if (path === "/internal/active" || path === "/internal/online") {
        const ids = input.userIds;
        if (
          !Array.isArray(ids) ||
          ids.length === 0 ||
          ids.length > MAX_ACTIVE_LOOKUP ||
          !ids.every((id) => typeof id === "string" && OBJECT_ID.test(id))
        ) {
          return send(res, 400, { error: "Invalid users" });
        }
        if (path === "/internal/online") {
          return send(res, 200, { online: (ids as string[]).filter((id) => online.has(id)) });
        }
        return send(res, 200, { active: (ids as string[]).filter((id) => visible.has(id)) });
      }

      if (path === "/internal/disconnect") {
        if (typeof input.userId !== "string" || !OBJECT_ID.test(input.userId)) {
          return send(res, 400, { error: "Invalid user" });
        }
        io.in(userRoom(input.userId)).disconnectSockets(true);
        return send(res, 204);
      }

      const to = input.to;
      if (
        !Array.isArray(to) ||
        to.length === 0 ||
        to.length > MAX_TARGETS_PER_EMIT ||
        !to.every((id) => typeof id === "string" && OBJECT_ID.test(id))
      ) {
        return send(res, 400, { error: "Invalid recipients" });
      }
      if (typeof input.event !== "string" || !PUSHABLE_EVENTS.has(input.event)) {
        return send(res, 400, { error: "Unknown event" });
      }
      if (input.event === "music:privacy" || input.event === "interaction:changed") {
        for (const id of new Set(to as string[])) playback.refresh(id);
        if (input.event === "music:privacy") return send(res, 204);
      }
      if (input.event === "interaction:changed") {
        const peers = (input.payload as { peerIds?: unknown } | undefined)?.peerIds;
        if (Array.isArray(peers) && peers.length === 2 && peers.every(id => typeof id === "string" && OBJECT_ID.test(id))) {
          members.invalidate();
          for (const id of peers as string[]) {
            const other = peers.find(peer => peer !== id) as string;
            for (const socketId of online.get(id) ?? []) {
              const socket = io.sockets.sockets.get(socketId);
              if (!socket) continue;
              const data = socket.data as SocketData;
              for (const [conversation, peer] of data.conversations) if (peer === other) {
                data.conversations.delete(conversation);
                await socket.leave(convRoom(conversation));
              }
              await socket.leave(presenceRoom(other));
            }
          }
        }
      }
      for (const id of new Set(to as string[]))
        io.to(userRoom(id)).emit(input.event, input.payload ?? {});
      return send(res, 204);
    }

    return send(res, 404, { error: "Not found" });
  }

  // ---- Connection authentication: a valid, unexpired access token or nothing. ----
  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    const principal = verifyToken(token, config.jwtSecret);
    if (!principal || !(await members.sessionAllowed(token, true))) return next(new Error("unauthorized"));
    if ((online.get(principal.userId)?.size ?? 0) >= config.maxConnectionsPerUser) {
      return next(new Error("too_many_connections"));
    }
    (socket.data as SocketData & { expiresAt: number }).userId = principal.userId;
    (socket.data as { expiresAt: number }).expiresAt = principal.expiresAt;
    next();
  });

  io.on("connection", (socket: Socket) => {
    const data = socket.data as SocketData & { expiresAt: number };
    const userId = data.userId;
    data.conversations = new Map();

    socket.join(userRoom(userId));
    const sockets = online.get(userId) ?? new Set<string>();
    const firstConnection = sockets.size === 0;
    sockets.add(socket.id);
    online.set(userId, sockets);
    if (firstConnection) io.to(presenceRoom(userId)).emit("presence", { userId, online: true });

    // The connection is only as valid as the token. When it expires the client is dropped and
    // reconnects with a fresh one, so a stolen or revoked session cannot stay connected.
    const expiryTimer = setTimeout(
      () => socket.disconnect(true),
      Math.max(0, data.expiresAt - Date.now()) + 1000,
    );
    expiryTimer.unref();

    const verifySession = () => members.sessionAllowed(socket.handshake.auth.token);
    const refreshPlayback = playback.connect(socket, userId);
    const sessionTimer = setInterval(() => {
      void verifySession().then((allowed) => {
        if (!allowed) socket.disconnect(true);
        else refreshPlayback();
      });
    }, 15000);
    sessionTimer.unref();
    const sessionChecks = new TokenBucket(30, 10);
    // Session checks may finish out of order. Apply play/pause and watch/leave in wire order.
    let pendingMusic = Promise.resolve();
    socket.use(([event], next) => {
      if (!sessionChecks.take()) return next(new Error("rate_limited"));
      const checked = verifySession();
      const proceed = (allowed: boolean) => {
        if (!allowed) socket.disconnect(true);
        else if (socket.connected) next();
      };
      if (event === "music:playback" || event === "music:watch") {
        pendingMusic = pendingMusic.then(() => checked).then(proceed);
      } else void checked.then(proceed);
    });
    const bucket = new TokenBucket(20, 5);
    const joining = new Map<string, symbol>();

    socket.on("conversation:join", async (payload: unknown, ack?: Ack) => {
      const reply = typeof ack === "function" ? ack : () => undefined;
      const id = (payload as { conversationId?: unknown } | null)?.conversationId;
      if (typeof id !== "string" || !OBJECT_ID.test(id))
        return reply({ ok: false, error: "invalid" });
      if (!bucket.take()) return reply({ ok: false, error: "rate_limited" });
      if (data.conversations.size >= MAX_ROOMS_PER_SOCKET && !data.conversations.has(id)) {
        return reply({ ok: false, error: "too_many" });
      }
      const attempt = Symbol();
      joining.set(id, attempt);
      const participants = await members.participants(id);
      if (joining.get(id) !== attempt) return reply({ ok: false, error: "cancelled" });
      joining.delete(id);
      const other = participants?.find((p) => p !== userId);
      if (!socket.connected || !other || !participants?.includes(userId)) return reply({ ok: false, error: "forbidden" });
      if (data.conversations.size >= MAX_ROOMS_PER_SOCKET && !data.conversations.has(id)) {
        return reply({ ok: false, error: "too_many" });
      }

      data.conversations.set(id, other);
      await socket.join([convRoom(id), presenceRoom(other)]);
      if (data.conversations.get(id) !== other) return;
      const otherOnline = Boolean(online.get(other)?.size);
      socket.emit("presence", { userId: other, online: otherOnline });
      reply({ ok: true, online: otherOnline });
    });

    socket.on("conversation:leave", (payload: unknown) => {
      const id = (payload as { conversationId?: unknown } | null)?.conversationId;
      if (typeof id !== "string") return;
      joining.delete(id);
      const other = data.conversations.get(id);
      if (!other) return;
      data.conversations.delete(id);
      void socket.leave(convRoom(id));
      if (![...data.conversations.values()].includes(other)) void socket.leave(presenceRoom(other));
    });

    socket.on("typing", async (payload: unknown) => {
      const p = payload as { conversationId?: unknown; typing?: unknown } | null;
      if (typeof p?.conversationId !== "string" || typeof p.typing !== "boolean") return;
      // Only for conversations this socket was verified to belong to.
      if (!data.conversations.has(p.conversationId) || !socket.rooms.has(convRoom(p.conversationId))) return;
      if (!bucket.take()) return;
      if (!await members.canInteract(p.conversationId, userId)) return;
      if (!socket.connected || !socket.rooms.has(convRoom(p.conversationId))) return;
      socket.to(convRoom(p.conversationId)).emit("typing", {
        conversationId: p.conversationId,
        userId,
        typing: p.typing,
      });
    });

    // The browser says whether its tab is on screen. A visible tab already shows new messages,
    // so the API skips the push notification for that person.
    socket.on("visibility", (payload: unknown) => {
      const v = (payload as { visible?: unknown } | null)?.visible;
      if (typeof v === "boolean") markVisible(userId, socket.id, v);
    });

    socket.on("disconnect", () => {
      clearTimeout(expiryTimer);
      clearInterval(sessionTimer);
      markVisible(userId, socket.id, false);
      const set = online.get(userId);
      set?.delete(socket.id);
      if (set && set.size === 0) {
        online.delete(userId);
        io.to(presenceRoom(userId)).emit("presence", { userId, online: false });
      }
    });
  });

  return {
    httpServer,
    io,
    /** Number of users with at least one open connection. */
    onlineUsers: () => online.size,
    close: () =>
      new Promise<void>((resolve) => {
        void io.close(() => resolve());
      }),
  };
}
