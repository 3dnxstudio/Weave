import type { NodeId, PeerState, SyncTransport, WireMessage } from "@weave/crdt";

export interface PresenceManagerOptions {
  room: string;
  nodeId: NodeId;
  user?: string;
  name: string;
  color: string;
  /** Colors to choose from when another peer already has this one. None if the color must not change. */
  palette?: readonly string[];
  initial: Record<string, unknown>;
  /** Says which version of the program runs here (see `hasOtherVersion`). */
  version?: string;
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
  private readonly user: string;
  private name: string;
  private ownColor: string;
  private readonly palette: readonly string[];
  private readonly localPresence: Record<string, unknown>;
  private readonly peersMap = new Map<NodeId, PeerState>();
  private readonly version: string | undefined;
  private readonly versions = new Map<NodeId, string>();
  private readonly transport: SyncTransport | undefined;
  private readonly throttleMs: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly onChange: () => void;

  private isAway = false;
  private lastBroadcastAt = 0;
  private unsubscribeTransport: (() => void) | undefined;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private trailingTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: PresenceManagerOptions) {
    this.room = options.room;
    this.nodeId = options.nodeId;
    this.user = options.user ?? options.nodeId;
    this.name = options.name;
    this.ownColor = options.color;
    this.palette = options.palette ?? [];
    this.localPresence = { ...options.initial };
    this.version = options.version;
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

  get color(): string {
    return this.ownColor;
  }

  setName(name: string): void {
    this.name = name;
    this.broadcast(false);
  }

  get(key: string): unknown {
    return this.localPresence[key];
  }

  set(key: string, value: unknown): void {
    this.localPresence[key] = value;
    this.broadcast(false);
  }

  /** Tells the others whether this page is hidden. */
  setAway(isAway: boolean): void {
    if (this.isAway === isAway) return;
    this.isAway = isAway;
    this.broadcast(true);
    this.onChange();
  }

  /**
   * True for exactly one of the peers that see each other: the one whose identifier comes first. A hidden page
   * leaves its turn, as browsers stop its animations.
   */
  isHost(): boolean {
    return !this.isAway && this.getPeers().every((peer) => peer.isAway || this.nodeId < peer.id);
  }

  /** True if someone here runs a version of the program that does not declare the same shared state. */
  hasOtherVersion(): boolean {
    return this.getPeers().some(({ id }) => this.versions.has(id) && this.versions.get(id) !== this.version);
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
        ...(this.user !== this.nodeId && { __user: this.user }),
        __color: this.color,
        ...(this.version && { __version: this.version }),
        ...(this.isAway && { __away: true }),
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

    if (msg.type === "PRESENCE" && msg.data && typeof msg.data === "object") {
      const isNew = !this.peersMap.has(msg.from);
      const { __name, __user, __color, __away, __version, ...rest } = msg.data;
      if (typeof __version === "string") this.versions.set(msg.from, __version);
      this.peersMap.set(msg.from, {
        id: msg.from,
        user: typeof __user === "string" ? __user : msg.from,
        name: typeof __name === "string" ? __name : msg.from,
        color: typeof __color === "string" ? __color : "#6366f1",
        presence: rest,
        lastSeen: this.now(),
        ...(__away === true && { isAway: true })
      });
      this.avoidSameColor();
      this.onChange();
      // It knows nobody yet, and should not have to wait for the next heartbeat
      if (isNew) this.broadcast(true);
    }
  }

  /** Of two peers with the same color, the one whose identifier comes last takes another, if one is free. */
  private avoidSameColor(): void {
    const peers = Array.from(this.peersMap.values());
    if (!peers.some((peer) => peer.color === this.ownColor && peer.id < this.nodeId)) return;
    const free = this.palette.find((color) => peers.every((peer) => peer.color !== color));
    if (!free) return;
    this.ownColor = free;
    this.broadcast(true);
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
