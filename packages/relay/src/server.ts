import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { NodeId, WireMessage } from "@weave/crdt";
import { WebSocket, WebSocketServer } from "ws";

export interface RelayConfig {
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
}

/**
 * Attaches a schema-blind Weave room relay to an existing Node HTTP server.
 * Routes WireMessage JSON frames strictly by `room` (and by `to` when they have one)
 * and synthesizes PRESENCE_BYE automatically on socket disconnect.
 */
export function attachRelayToHttpServer(
  httpServer: HttpServer,
  options: { path?: string } = {}
): AttachedRelay {
  const wss = new WebSocketServer({
    server: httpServer,
    path: options.path
  });

  const rooms = new Map<string, Set<ClientMeta>>();
  const clients = new Map<WebSocket, ClientMeta>();

  const joinRoom = (meta: ClientMeta, room: string): void => {
    if (meta.room && meta.room !== room) {
      const prev = rooms.get(meta.room);
      prev?.delete(meta);
      if (prev && prev.size === 0) rooms.delete(meta.room);
    }
    meta.room = room;
    let bucket = rooms.get(room);
    if (!bucket) {
      bucket = new Set();
      rooms.set(room, bucket);
    }
    bucket.add(meta);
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
      peer.ws.send(payload);
    }
  };

  wss.on("connection", (ws, req) => {
    const parsedUrl = new URL(req.url ?? "/", "http://localhost");
    const initialRoom = parsedUrl.searchParams.get("room") ?? "";
    const initialNodeId = parsedUrl.searchParams.get("nodeId") ?? "";

    const meta: ClientMeta = {
      ws,
      room: initialRoom,
      nodeId: initialNodeId
    };
    clients.set(ws, meta);
    if (initialRoom) {
      joinRoom(meta, initialRoom);
    }

    ws.on("message", (raw) => {
      let msg: WireMessage;
      try {
        msg = JSON.parse(String(raw)) as WireMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object" || typeof msg.type !== "string" || typeof msg.room !== "string") {
        return;
      }

      if (!meta.nodeId && typeof msg.from === "string") {
        meta.nodeId = msg.from;
      }
      if (meta.room !== msg.room) {
        joinRoom(meta, msg.room);
      }

      broadcast(msg.room, msg, meta.nodeId || msg.from);
    });

    ws.on("close", () => {
      clients.delete(ws);
      if (meta.room) {
        const bucket = rooms.get(meta.room);
        bucket?.delete(meta);
        if (meta.nodeId) {
          broadcast(
            meta.room,
            { type: "PRESENCE_BYE", room: meta.room, from: meta.nodeId },
            meta.nodeId
          );
        }
        if (bucket && bucket.size === 0) {
          rooms.delete(meta.room);
        }
      }
    });
  });

  return {
    wss,
    broadcast,
    roomCount: () => rooms.size,
    clientCount: () => clients.size,
    close: () =>
      new Promise<void>((resolve, reject) => {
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

  const relay = attachRelayToHttpServer(httpServer, { path: config.path });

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
