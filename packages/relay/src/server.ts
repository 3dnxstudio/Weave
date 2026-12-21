import { createServer, type IncomingMessage, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { NodeId, WireMessage } from "@weave/crdt";
import { WebSocket, WebSocketServer } from "ws";

/** What protects a relay from its clients. The defaults suit the apps made with Weave. */
export interface RelayLimits {
  /** Largest message accepted, in bytes (default: 16 MB). A room travels in a single one when someone joins it. */
  maxMessageBytes?: number;
  /** Messages that a client can send each second, with twice as many at once (default: 1000). */
  maxMessagesPerSecond?: number;
  /** Clients connected at the same time (default: 1000). */
  maxClients?: number;
  /** Time between two checks that clients are still there (default: 30 s). */
  heartbeatMs?: number;
  /**
   * Pages that can connect, such as `["https://app.example.com"]`, or `"same"` for those that the server of the
   * relay gives itself (default: all of them). Only browsers say where they come from: this is not an access control.
   */
  allowedOrigins?: readonly string[] | "same";
  /** Accepts or refuses a client, from its request: a token in its address, a cookie... (default: accepts them all). */
  authorize?: (request: IncomingMessage) => boolean;
}

export interface RelayConfig extends RelayLimits {
  port?: number;
  host?: string;
  path?: string;
}

export interface RoomBroadcaster {
  broadcast(room: string, message: WireMessage, excludeNodeId?: string): void;
}

export interface AttachedRelay extends RoomBroadcaster {
  readonly wss: WebSocketServer;
  roomCount(): number;
  clientCount(): number;
  close(): Promise<void>;
}

export interface RelayServer extends AttachedRelay {
  readonly port: number;
  readonly host: string;
  readonly url: string;
}

interface ClientMeta {
  ws: WebSocket;
  room: string;
  nodeId: NodeId;
  /** Has answered since the last check. */
  isAlive: boolean;
  /** Messages it can still send for now. */
  allowance: number;
  refilledAt: number;
}

/** Time left to a client to prove that it is still there, when another one comes with the same identifier. */
const PROOF_MS = 2000;
/** Codes of the WebSocket protocol, then our own. */
const POLICY_VIOLATION = 1008;
const TRY_AGAIN_LATER = 1013;
const ALREADY_HERE = 4009;

/** Address asked by a client. It can contain anything, such as `//`, which is not an address. */
function queryOf(url = "/"): URLSearchParams {
  const start = url.indexOf("?");
  return new URLSearchParams(start === -1 ? "" : url.slice(start));
}

function isAllowedOrigin(allowed: RelayLimits["allowedOrigins"], { headers }: IncomingMessage): boolean {
  const { origin, host } = headers;
  if (!allowed || !origin) return true;
  if (allowed !== "same") return allowed.includes(origin);
  return origin.replace(/^https?:\/\//, "") === host;
}

/**
 * Attaches a schema-blind Weave room relay to an existing Node HTTP server.
 * Routes WireMessage JSON frames strictly by `room` (and by `to` when they have one)
 * and synthesizes PRESENCE_BYE automatically on socket disconnect.
 */
export function attachRelayToHttpServer(
  httpServer: HttpServer,
  options: RelayLimits & { path?: string } = {}
): AttachedRelay {
  const { maxMessageBytes = 16 * 1024 * 1024, maxMessagesPerSecond = 1000, maxClients = 1000, heartbeatMs = 30_000 } = options;
  const wss = new WebSocketServer({
    server: httpServer,
    path: options.path,
    maxPayload: maxMessageBytes,
    verifyClient: ({ req }: { req: IncomingMessage }) =>
      isAllowedOrigin(options.allowedOrigins, req) && (options.authorize?.(req) ?? true)
  });

  const rooms = new Map<string, Set<ClientMeta>>();
  const clients = new Map<WebSocket, ClientMeta>();

  /** Takes a client out of its room, and tells the others. */
  const leaveRoom = (meta: ClientMeta): void => {
    const bucket = rooms.get(meta.room);
    if (!bucket?.delete(meta)) return;
    if (bucket.size === 0) rooms.delete(meta.room);
    if (meta.nodeId) broadcast(meta.room, { type: "PRESENCE_BYE", room: meta.room, from: meta.nodeId }, meta.nodeId);
  };

  /** Closes a client that no longer answers, without waiting for the network to notice. */
  const checkAlive = (meta: ClientMeta): void => {
    meta.isAlive = false;
    meta.ws.ping();
  };

  /**
   * Returns false if someone else already has this identifier in the room: nobody can speak for another peer, nor
   * make it look gone. After a change of network, the other one is the former connection of the same page. It does
   * not answer any more, and leaves its place to the next attempt.
   */
  const joinRoom = (meta: ClientMeta, room: string): boolean => {
    for (const peer of rooms.get(room) ?? []) {
      if (!meta.nodeId || peer === meta || peer.nodeId !== meta.nodeId) continue;
      checkAlive(peer);
      setTimeout(() => {
        if (!peer.isAlive) peer.ws.terminate();
      }, PROOF_MS).unref();
      meta.ws.close(ALREADY_HERE, "This peer is already in the room");
      return false;
    }
    if (meta.room !== room) leaveRoom(meta);
    meta.room = room;
    let bucket = rooms.get(room);
    if (!bucket) {
      bucket = new Set();
      rooms.set(room, bucket);
    }
    bucket.add(meta);
    return true;
  };

  const broadcast = (room: string, message: WireMessage, excludeNodeId?: string): void => {
    const bucket = rooms.get(room);
    if (!bucket) return;
    const payload = JSON.stringify(message);
    const to = "to" in message ? message.to : undefined;

    for (const peer of bucket) {
      if (peer.ws.readyState !== WebSocket.OPEN) continue;
      if (excludeNodeId && peer.nodeId === excludeNodeId) continue;
      if (to && peer.nodeId && peer.nodeId !== to) continue;
      // Does not read what it receives: keeping everything for it would exhaust the memory
      if (peer.ws.bufferedAmount > 4 * maxMessageBytes) peer.ws.terminate();
      else peer.ws.send(payload);
    }
  };

  wss.on("connection", (ws, req) => {
    ws.on("error", () => {}); // An invalid or too large message: the client is closed. Without this, the relay would stop
    if (clients.size >= maxClients) {
      ws.close(TRY_AGAIN_LATER, "Too many clients");
      return;
    }
    const query = queryOf(req.url);
    const meta: ClientMeta = {
      ws,
      room: "",
      nodeId: query.get("nodeId") ?? "",
      isAlive: true,
      allowance: 2 * maxMessagesPerSecond,
      refilledAt: performance.now()
    };
    clients.set(ws, meta);
    ws.on("pong", () => (meta.isAlive = true));
    const initialRoom = query.get("room");
    if (initialRoom) joinRoom(meta, initialRoom);

    /** False once a client sends more than it may. */
    const spendMessage = (): boolean => {
      const now = performance.now();
      const refill = ((now - meta.refilledAt) / 1000) * maxMessagesPerSecond;
      meta.allowance = Math.min(2 * maxMessagesPerSecond, meta.allowance + refill) - 1;
      meta.refilledAt = now;
      return meta.allowance >= 0;
    };

    ws.on("message", (raw) => {
      if (ws.readyState !== WebSocket.OPEN) return; // Refused, but still sending
      meta.isAlive = true;
      if (!spendMessage()) {
        ws.close(POLICY_VIOLATION, "Too many messages");
        return;
      }
      let msg: WireMessage;
      try {
        msg = JSON.parse(String(raw)) as WireMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object" || typeof msg.type !== "string" || typeof msg.room !== "string") {
        return;
      }
      if (typeof msg.from !== "string" || !msg.from) return;

      if (!meta.nodeId) meta.nodeId = msg.from;
      if (msg.from !== meta.nodeId) return; // Nobody can speak for another peer
      if (meta.room !== msg.room && !joinRoom(meta, msg.room)) return;

      broadcast(msg.room, msg, meta.nodeId);
    });

    ws.on("close", () => {
      clients.delete(ws);
      leaveRoom(meta);
    });
  });

  const heartbeat = setInterval(() => {
    for (const meta of clients.values()) {
      if (meta.isAlive) checkAlive(meta);
      else meta.ws.terminate();
    }
  }, heartbeatMs);
  heartbeat.unref();

  return {
    wss,
    broadcast,
    roomCount: () => rooms.size,
    clientCount: () => clients.size,
    close: () =>
      new Promise<void>((resolve, reject) => {
        clearInterval(heartbeat);
        for (const ws of clients.keys()) {
          ws.terminate();
        }
        clients.clear();
        rooms.clear();
        wss.close((err) => (err ? reject(err) : resolve()));
      })
  };
}

/** Starts a standalone schema-blind WebSocket relay server. */
export async function createRelayServer(config: RelayConfig = {}): Promise<RelayServer> {
  const host = config.host ?? "127.0.0.1";
  const requestedPort = config.port ?? 8787;
  const httpServer = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("Weave Relay OK\n");
  });

  const relay = attachRelayToHttpServer(httpServer, config);

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(requestedPort, host, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  const address = httpServer.address() as AddressInfo;
  const port = address.port;
  const url = `ws://${host}:${port}${config.path ?? ""}`;

  return {
    ...relay,
    port,
    host,
    url,
    async close(): Promise<void> {
      await relay.close();
      await new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
  };
}

export function describeRelay(config: { port: number; host?: string }): string {
  const host = config.host ?? "127.0.0.1";
  return `ws://${host}:${config.port}`;
}
