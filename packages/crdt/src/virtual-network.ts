import type { NodeId, SyncTransport, WireMessage } from "./types.js";

export interface InFlightPacket {
  to: NodeId;
  message: WireMessage;
}

export interface VirtualNetworkOptions {
  /** If true, packets are delivered immediately instead of queued for manual chaos control. */
  immediate?: boolean;
  onPacket?: (packet: InFlightPacket) => void;
}

interface PeerSlot {
  room: string;
  online: boolean;
  handlers: Set<(msg: WireMessage) => void>;
}

function cloneWireMessage(message: WireMessage): WireMessage {
  return JSON.parse(JSON.stringify(message)) as WireMessage;
}

/**
 * In-memory deterministic network simulator supporting per-peer disconnects,
 * packet reordering, duplication, and packet loss. Used by tests and the M0 fuzzer.
 */
export class VirtualNetwork {
  private readonly peers = new Map<NodeId, PeerSlot>();
  private readonly queue: InFlightPacket[] = [];
  private readonly immediate: boolean;
  private readonly onPacket: ((packet: InFlightPacket) => void) | undefined;

  constructor(options: VirtualNetworkOptions = {}) {
    this.immediate = options.immediate ?? false;
    this.onPacket = options.onPacket;
  }

  createTransport(nodeId: NodeId): SyncTransport {
    return new VirtualBusTransport(this, nodeId);
  }

  /** Cuts or restores network connectivity for a single peer. */
  setOnline(nodeId: NodeId, online: boolean): void {
    const slot = this.peers.get(nodeId);
    if (slot) {
      slot.online = online;
    }
  }

  isOnline(nodeId: NodeId): boolean {
    return this.peers.get(nodeId)?.online ?? false;
  }

  pendingCount(): number {
    return this.queue.length;
  }

  /** Delivers the first queued packet (dropped if the recipient is offline). */
  deliverNext(): boolean {
    const packet = this.queue.shift();
    if (!packet) return false;
    this.dispatch(packet);
    return true;
  }

  /** Delivers a random queued packet (simulates out-of-order network delivery). */
  deliverRandom(rng: () => number): boolean {
    if (this.queue.length === 0) return false;
    const idx = Math.floor(rng() * this.queue.length);
    const [packet] = this.queue.splice(idx, 1);
    if (!packet) return false;
    this.dispatch(packet);
    return true;
  }

  /** Duplicates an in-flight packet (simulates network retransmissions). */
  duplicateRandom(rng: () => number): boolean {
    if (this.queue.length === 0) return false;
    const idx = Math.floor(rng() * this.queue.length);
    const packet = this.queue[idx];
    if (!packet) return false;
    this.queue.push({
      to: packet.to,
      message: cloneWireMessage(packet.message)
    });
    return true;
  }

  /** Drops an in-flight packet (simulates packet loss). */
  dropRandom(rng: () => number): boolean {
    if (this.queue.length === 0) return false;
    const idx = Math.floor(rng() * this.queue.length);
    this.queue.splice(idx, 1);
    return true;
  }

  /** Drains the entire queue, delivering all pending packets. */
  deliverAll(): number {
    let delivered = 0;
    while (this.queue.length > 0) {
      if (this.deliverNext()) delivered++;
    }
    return delivered;
  }

  /** @internal */
  register(room: string, nodeId: NodeId): PeerSlot {
    let slot = this.peers.get(nodeId);
    if (!slot) {
      slot = { room, online: true, handlers: new Set() };
      this.peers.set(nodeId, slot);
    } else {
      slot.room = room;
      slot.online = true;
    }
    return slot;
  }

  /** @internal */
  unregister(nodeId: NodeId): void {
    this.peers.delete(nodeId);
  }

  /** @internal */
  enqueue(from: NodeId, message: WireMessage): void {
    const sender = this.peers.get(from);
    if (!sender || !sender.online) {
      // Offline: packets never leave the device
      return;
    }

    for (const [peerId, slot] of this.peers.entries()) {
      if (peerId === from || slot.room !== message.room) continue;
      if (message.type === "SYNC_RES" && message.to !== peerId) continue;

      const packet: InFlightPacket = {
        to: peerId,
        message: cloneWireMessage(message)
      };

      if (this.immediate) {
        this.dispatch(packet);
      } else {
        this.queue.push(packet);
      }
    }
  }

  private dispatch(packet: InFlightPacket): void {
    const target = this.peers.get(packet.to);
    if (!target || !target.online) return;
    this.onPacket?.(packet);
    for (const handler of target.handlers) {
      handler(packet.message);
    }
  }
}

class VirtualBusTransport implements SyncTransport {
  private readonly net: VirtualNetwork;
  private readonly nodeId: NodeId;
  private readonly pendingHandlers = new Set<(msg: WireMessage) => void>();
  private slot: PeerSlot | undefined;

  constructor(net: VirtualNetwork, nodeId: NodeId) {
    this.net = net;
    this.nodeId = nodeId;
  }

  connect(room: string, nodeId: NodeId): void {
    this.slot = this.net.register(room, nodeId);
    for (const h of this.pendingHandlers) {
      this.slot.handlers.add(h);
    }
  }

  send(message: WireMessage): void {
    this.net.enqueue(this.nodeId, message);
  }

  onMessage(handler: (message: WireMessage) => void): () => void {
    this.pendingHandlers.add(handler);
    this.slot?.handlers.add(handler);
    return () => {
      this.pendingHandlers.delete(handler);
      this.slot?.handlers.delete(handler);
    };
  }

  disconnect(): void {
    this.net.unregister(this.nodeId);
    this.slot = undefined;
  }
}
