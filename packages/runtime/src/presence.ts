import type { NodeId, PeerState, SyncTransport, WireMessage } from "@weave/crdt";

export interface PresenceManagerOptions {
  room: string;
  nodeId: NodeId;
  name: string;
  color: string;
  initial: Record<string, unknown>;
  transport?: SyncTransport;
  throttleMs?: number;
  ttlMs?: number;
  now?: () => number;
  onChange: () => void;
}

/**
 * Manages ephemeral `presence` state and the list of active remote `peers`.
 * Includes rate throttling (30 Hz default), heartbeat, TTL expiry, and bye cleanup.
 */
export class PresenceManager {
  private readonly room: string;
  private readonly nodeId: NodeId;
  private readonly name: string;
  private readonly color: string;
  private readonly localPresence: Record<string, unknown>;
  private readonly peersMap = new Map<NodeId, PeerState>();
  private readonly transport: SyncTransport | undefined;
  private readonly throttleMs: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly onChange: () => void;

  private lastBroadcastAt = 0;
  private unsubscribeTransport: (() => void) | undefined;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private trailingTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: PresenceManagerOptions) {
    this.room = options.room;
    this.nodeId = options.nodeId;
    this.name = options.name;
    this.color = options.color;
    this.localPresence = { ...options.initial };
    this.transport = options.transport;
    this.throttleMs = options.throttleMs ?? 33;
    this.ttlMs = options.ttlMs ?? 6000;
    this.now = options.now ?? (() => Date.now());
    this.onChange = options.onChange;

    if (this.transport) {
      this.unsubscribeTransport = this.transport.onMessage((msg) => this.handleMessage(msg));
      this.broadcast(true);
      if (typeof setInterval !== "undefined") {
        this.heartbeatTimer = setInterval(() => {
          this.pruneExpired();
          this.broadcast(true);
        }, 2000);
        // Prevent the heartbeat interval from keeping Node.js test processes alive
        const maybeNodeTimer = this.heartbeatTimer as unknown as { unref?: () => void };
        maybeNodeTimer?.unref?.();
      }
    }
  }

  get(key: string): unknown {
    return this.localPresence[key];
  }

  set(key: string, value: unknown): void {
    this.localPresence[key] = value;
    this.broadcast(false);
  }

  getPeers(): PeerState[] {
    this.pruneExpired();
    return Array.from(this.peersMap.values());
  }

  broadcast(force: boolean): void {
    if (!this.transport) return;
    const t = this.now();
    const elapsed = t - this.lastBroadcastAt;
    if (!force && elapsed < this.throttleMs) {
      // Trailing edge: the last update of a burst must still reach peers without waiting for a heartbeat
      this.scheduleTrailing(Math.min(this.throttleMs, this.throttleMs - elapsed));
      return;
    }
    this.clearTrailing();
    this.lastBroadcastAt = t;

    this.transport.send({
      type: "PRESENCE",
      room: this.room,
      from: this.nodeId,
      ttlMs: this.ttlMs,
      data: {
        __name: this.name,
        __color: this.color,
        ...this.localPresence
      }
    });
  }

  destroy(): void {
    if (this.heartbeatTimer !== undefined) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
    this.clearTrailing();
    this.transport?.send({
      type: "PRESENCE_BYE",
      room: this.room,
      from: this.nodeId
    });
    this.unsubscribeTransport?.();
    this.unsubscribeTransport = undefined;
  }

  private scheduleTrailing(delayMs: number): void {
    if (this.trailingTimer !== undefined) return;
    this.trailingTimer = setTimeout(() => {
      this.trailingTimer = undefined;
      this.broadcast(true);
    }, delayMs);
    const maybeNodeTimer = this.trailingTimer as unknown as { unref?: () => void };
    maybeNodeTimer?.unref?.();
  }

  private clearTrailing(): void {
    if (this.trailingTimer === undefined) return;
    clearTimeout(this.trailingTimer);
    this.trailingTimer = undefined;
  }

  private handleMessage(msg: WireMessage): void {
    if (msg.room !== this.room || msg.from === this.nodeId) return;

    if (msg.type === "PRESENCE_BYE") {
      if (this.peersMap.delete(msg.from)) {
        this.onChange();
      }
      return;
    }

    if (msg.type === "PRESENCE") {
      const { __name, __color, ...rest } = msg.data;
      this.peersMap.set(msg.from, {
        id: msg.from,
        name: typeof __name === "string" ? __name : msg.from,
        color: typeof __color === "string" ? __color : "#6366f1",
        presence: rest,
        lastSeen: this.now()
      });
      this.onChange();
    }
  }

  private pruneExpired(): void {
    const cutoff = this.now() - this.ttlMs;
    let changed = false;
    for (const [id, peer] of this.peersMap.entries()) {
      if (peer.lastSeen < cutoff) {
        this.peersMap.delete(id);
        changed = true;
      }
    }
    if (changed) {
      this.onChange();
    }
  }
}
