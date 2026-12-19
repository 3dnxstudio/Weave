import type { NodeId, SyncTransport, WireMessage } from "./types.js";

export interface InFlightPacket {
  to: NodeId;
  message: WireMessage;
}

export interface VirtualNetworkOptions {
  /** Si true, les paquets sont livrés immédiatement (pratique hors chaos). Par défaut false (file contrôlée). */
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
 * Réseau virtuel en mémoire permettant de simuler coupures, réordonnancement,
 * duplication et perte de paquets. Utilisé par le fuzzer J0 et le Playground J2.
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

  /** Coupe ou rétablit la connexion réseau d'un pair spécifique. */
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

  /** Livre le premier paquet de la file (ignore si le destinataire est hors-ligne). */
  deliverNext(): boolean {
    const packet = this.queue.shift();
    if (!packet) return false;
    this.dispatch(packet);
    return true;
  }

  /** Livre un paquet aléatoire de la file (simule un réseau qui réordonne les paquets). */
  deliverRandom(rng: () => number): boolean {
    if (this.queue.length === 0) return false;
    const idx = Math.floor(rng() * this.queue.length);
    const [packet] = this.queue.splice(idx, 1);
    if (!packet) return false;
    this.dispatch(packet);
    return true;
  }

  /** Duplique un paquet en vol (simule les retransmissions réseau). */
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

  /** Supprime un paquet en vol (simule une perte de paquet). */
  dropRandom(rng: () => number): boolean {
    if (this.queue.length === 0) return false;
    const idx = Math.floor(rng() * this.queue.length);
    this.queue.splice(idx, 1);
    return true;
  }

  /** Vide toute la file en livrant tous les paquets en attente. */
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
      // Hors-ligne : le paquet ne quitte jamais la machine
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
