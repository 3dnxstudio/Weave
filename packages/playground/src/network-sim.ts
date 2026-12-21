import type { NodeId, SyncTransport, WireMessage } from "@weave/crdt";

export interface PacketLogEntry {
  id: number;
  timestamp: string;
  from: NodeId;
  to: NodeId;
  type: WireMessage["type"];
  bytes: number;
  summary: string;
  delayMs: number;
}

/** A message at the moment it is sent, before its latency. */
export interface Transit {
  from: NodeId;
  type: WireMessage["type"];
  /** Reachable recipients with their delay, or `null` when the sender is offline and nothing leaves. */
  recipients: Array<{ to: NodeId; delayMs: number }> | null;
}

interface PeerRecord {
  room: string;
  online: boolean;
  handlers: Set<(msg: WireMessage) => void>;
}

function formatTime(): string {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  const ms = String(d.getMilliseconds()).padStart(3, "0");
  return `${hh}:${mm}:${ss}.${ms}`;
}

function summarizeMessage(msg: WireMessage): string {
  if (msg.type === "DELTA") {
    const keys = Object.keys(msg.patch.fields);
    return `DELTA [${keys.join(", ")}]`;
  }
  if (msg.type === "SYNC_REQ") return "SYNC_REQ (digest of what it has)";
  if (msg.type === "SYNC_RES") return `SYNC_RES → ${msg.to} [${Object.keys(msg.state.fields).join(", ") || "nothing new"}]`;
  if (msg.type === "SYNC_HAVE") return "SYNC_HAVE (up to date)";
  if (msg.type === "PRESENCE") {
    const keys = Object.keys(msg.data).filter((k) => !k.startsWith("__"));
    return `PRESENCE [${keys.join(", ")}]`;
  }
  return "PRESENCE_BYE";
}

/**
 * Real-time in-browser network simulator for the Playground:
 * - per-client Airplane Mode toggles
 * - configurable latency (0–2000 ms) + optional packet reordering jitter
 * - byte-level telemetry log for every delivered packet
 */
export class PlaygroundNetwork {
  private readonly peers = new Map<NodeId, PeerRecord>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private latencyMs = 0;
  private reorder = false;
  private seq = 0;
  private readonly logListeners = new Set<(entry: PacketLogEntry) => void>();
  private readonly transitListeners = new Set<(transit: Transit) => void>();

  setLatency(ms: number): void {
    this.latencyMs = Math.max(0, Math.min(3000, ms));
  }

  getLatency(): number {
    return this.latencyMs;
  }

  setReorder(enabled: boolean): void {
    this.reorder = enabled;
  }

  isReorder(): boolean {
    return this.reorder;
  }

  setOnline(nodeId: NodeId, online: boolean): void {
    const peer = this.peers.get(nodeId);
    if (peer) peer.online = online;
  }

  isOnline(nodeId: NodeId): boolean {
    return this.peers.get(nodeId)?.online ?? false;
  }

  onPacketLog(listener: (entry: PacketLogEntry) => void): () => void {
    this.logListeners.add(listener);
    return () => this.logListeners.delete(listener);
  }

  onTransit(listener: (transit: Transit) => void): () => void {
    this.transitListeners.add(listener);
    return () => this.transitListeners.delete(listener);
  }

  createTransport(nodeId: NodeId): SyncTransport {
    const net = this;
    const pendingHandlers = new Set<(msg: WireMessage) => void>();

    return {
      connect(room: string, id: NodeId): void {
        let rec = net.peers.get(id);
        if (!rec) {
          rec = { room, online: true, handlers: new Set() };
          net.peers.set(id, rec);
        } else {
          rec.room = room;
        }
        for (const h of pendingHandlers) rec.handlers.add(h);
      },
      send(message: WireMessage): void {
        net.route(nodeId, message);
      },
      onMessage(handler: (msg: WireMessage) => void): () => void {
        pendingHandlers.add(handler);
        net.peers.get(nodeId)?.handlers.add(handler);
        return () => {
          pendingHandlers.delete(handler);
          net.peers.get(nodeId)?.handlers.delete(handler);
        };
      },
      disconnect(): void {
        net.peers.delete(nodeId);
      }
    };
  }

  destroy(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.peers.clear();
  }

  private route(from: NodeId, message: WireMessage): void {
    const sender = this.peers.get(from);
    if (!sender) return;
    const recipients = sender.online
      ? this.deliverToRoom(from, sender.room, message)
      : null;
    for (const listener of this.transitListeners) listener({ from, type: message.type, recipients });
  }

  private deliverToRoom(from: NodeId, room: string, message: WireMessage): Array<{ to: NodeId; delayMs: number }> {
    const recipients: Array<{ to: NodeId; delayMs: number }> = [];

    const json = JSON.stringify(message);
    const bytes = json.length;

    for (const [to, target] of this.peers.entries()) {
      if (to === from || room !== message.room || target.room !== room) continue;
      if ("to" in message && message.to !== undefined && message.to !== to) continue;

      const cloned = JSON.parse(json) as WireMessage;
      const baseDelay = this.latencyMs;
      const jitter = this.reorder ? Math.floor(Math.random() * Math.max(120, baseDelay + 80)) : 0;
      const delayMs = baseDelay + jitter;
      if (target.online) recipients.push({ to, delayMs });

      const deliver = () => {
        const currentTarget = this.peers.get(to);
        if (!currentTarget || !currentTarget.online) return;

        const entry: PacketLogEntry = {
          id: ++this.seq,
          timestamp: formatTime(),
          from,
          to,
          type: cloned.type,
          bytes,
          summary: summarizeMessage(cloned),
          delayMs
        };
        for (const listener of this.logListeners) listener(entry);

        for (const handler of currentTarget.handlers) {
          handler(cloned);
        }
      };

      if (delayMs === 0) {
        deliver();
      } else {
        const timer = setTimeout(() => {
          this.timers.delete(timer);
          deliver();
        }, delayMs);
        this.timers.add(timer);
      }
    }
    return recipients;
  }
}
