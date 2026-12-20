import type { NodeId, SyncTransport, WireMessage } from "@weave/crdt";

type SignalMessage = Extract<WireMessage, { type: "SIGNAL" }>;

export interface WebRTCTransportOptions {
  /**
   * STUN and TURN servers helping browsers of different networks to find each other. None by default: only
   * peers of the same network connect directly. A STUN server sees the IP address of the users.
   */
  iceServers?: RTCIceServer[];
  /** Above this number of other peers, everything stays on the relay (default: 8). */
  maxPeers?: number;
  /** Time left to connect directly before giving up for a while (default: 10 s). */
  connectTimeoutMs?: number;
  /** Time before trying again (default: 30 s). */
  retryMs?: number;
  /** Replaces the connections of the browser, for tests. */
  createConnection?: (configuration: RTCConfiguration) => RTCPeerConnection;
}

/** A direct connection, open or in progress. */
interface Link {
  readonly peer: NodeId;
  /** Given by the caller, to ignore what comes late from an earlier attempt. */
  readonly session: string;
  readonly connection: RTCPeerConnection;
  channel: RTCDataChannel | null;
  isOpen: boolean;
  /** Start of a message being received in several parts. */
  partial: string;
  /** Steps of the connection, one after the other, so that candidates always come after the description. */
  steps: Promise<void>;
  timer: ReturnType<typeof setTimeout> | undefined;
}

interface Peer {
  link: Link | null;
  retryAt: number;
  lastDirectAt: number;
  /** The relay has lost it, while the direct connection remains. */
  isOffRelay: boolean;
}

/** In UTF-16 units. At most 3 bytes each, which stays under the 64 kB that every browser accepts. */
const MAX_PART = 16_000;
/** A connection often comes back by itself after a short cut. */
const CUT_MS = 3000;
/** Longer than the 2 s between two presence messages. */
const SILENCE_MS = 2500;

/**
 * Sends messages directly from browser to browser, using another transport (the relay) to put them in touch
 * and as a fallback. As soon as every known peer is connected directly, edits and presence no longer go
 * through the relay. If one of them is not, they all do, so that nobody misses a message.
 */
export class WebRTCTransport implements SyncTransport {
  private readonly relay: SyncTransport;
  private readonly iceServers: RTCIceServer[];
  private readonly maxPeers: number;
  private readonly connectTimeoutMs: number;
  private readonly retryMs: number;
  private readonly createConnection: ((configuration: RTCConfiguration) => RTCPeerConnection) | null;
  private readonly handlers = new Set<(message: WireMessage) => void>();
  private readonly statusHandlers = new Set<(online: boolean) => void>();
  private readonly peers = new Map<NodeId, Peer>();
  private room = "";
  private nodeId: NodeId = "";
  private isRelayOnline = true;

  constructor(relay: SyncTransport, options: WebRTCTransportOptions = {}) {
    this.relay = relay;
    this.iceServers = options.iceServers ?? [];
    this.maxPeers = options.maxPeers ?? 8;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 10_000;
    this.retryMs = options.retryMs ?? 30_000;
    // Without WebRTC, everything goes through the relay
    this.createConnection =
      options.createConnection ??
      (typeof RTCPeerConnection === "undefined" ? null : (configuration) => new RTCPeerConnection(configuration));
    relay.onMessage((message) => this.receiveFromRelay(message));
    relay.onStatusChange?.((online) => this.relayStatusChanged(online));
  }

  /** Number of peers connected directly. */
  get directPeers(): number {
    return Array.from(this.peers.values()).filter((peer) => peer.link?.isOpen).length;
  }

  connect(room: string, nodeId: NodeId): void {
    this.room = room;
    this.nodeId = nodeId;
    this.relay.connect(room, nodeId);
  }

  send(message: WireMessage): void {
    const to = "to" in message ? message.to : undefined;
    const recipients = to === undefined ? Array.from(this.peers.values()) : [this.peers.get(to)];
    const needsRelay =
      this.isRelayOnline &&
      // A request to sync also announces this peer to those it does not know yet
      (message.type === "SYNC_REQ" || recipients.length === 0 || recipients.some((peer) => !peer?.link?.isOpen));

    const text = JSON.stringify(message);
    let isMissed = false;
    for (const peer of recipients) {
      if (!peer?.link?.isOpen || (needsRelay && !peer.isOffRelay)) continue;
      if (!this.sendDirect(peer.link, text)) isMissed = true;
    }
    if (needsRelay || isMissed) this.relay.send(message);
  }

  onMessage(handler: (message: WireMessage) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  /** Online as long as someone can be reached, through the relay or directly. */
  onStatusChange(handler: (online: boolean) => void): () => void {
    this.statusHandlers.add(handler);
    return () => {
      this.statusHandlers.delete(handler);
    };
  }

  disconnect(): void {
    for (const { link } of this.peers.values()) {
      if (link) this.release(link);
    }
    this.peers.clear();
    this.relay.disconnect();
  }

  // --- Messages ---

  private receiveFromRelay(message: WireMessage): void {
    const { from } = message;
    if (message.type === "SIGNAL") {
      if (message.to === this.nodeId) this.receiveSignal(message);
      return;
    }
    if (message.type === "PRESENCE_BYE") {
      const peer = this.peers.get(from);
      if (peer?.link?.isOpen) {
        this.checkStillThere(peer, peer.link);
        return;
      }
      if (peer?.link) this.release(peer.link);
      this.peers.delete(from);
    } else {
      this.meet(from);
    }
    this.deliver(message);
  }

  private receiveDirect(link: Link, data: unknown): void {
    if (typeof data !== "string") return;
    link.partial += data.slice(1);
    if (data.startsWith("+")) return;
    const text = link.partial;
    link.partial = "";

    let message: WireMessage;
    try {
      message = JSON.parse(text) as WireMessage;
    } catch {
      return;
    }
    // Nobody can speak for another peer
    if (message?.room !== this.room || message.from !== link.peer || message.type === "SIGNAL") return;
    if (message.type === "PRESENCE_BYE") {
      this.release(link);
      this.peers.delete(link.peer);
    } else {
      this.peers.get(link.peer)!.lastDirectAt = Date.now();
    }
    this.deliver(message);
  }

  /** Sends a text in parts: the first character tells whether others follow. */
  private sendDirect(link: Link, text: string): boolean {
    try {
      for (let start = 0; start < text.length; ) {
        let end = Math.min(start + MAX_PART, text.length);
        const last = text.charCodeAt(end - 1);
        if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--; // Do not cut an emoji in two
        link.channel!.send((end < text.length ? "+" : ".") + text.slice(start, end));
        start = end;
      }
      return true;
    } catch {
      this.closeLink(link); // Closed meanwhile, or too much waiting to be sent
      return false;
    }
  }

  private deliver(message: WireMessage): void {
    for (const handler of this.handlers) handler(message);
  }

  // --- Connections ---

  /** Called for every message received through the relay. */
  private meet(id: NodeId): void {
    if (id === this.nodeId) return;
    let peer = this.peers.get(id);
    if (!peer) {
      peer = { link: null, retryAt: 0, lastDirectAt: 0, isOffRelay: false };
      this.peers.set(id, peer);
    }
    peer.isOffRelay = false;
    // Only one side calls, so that two calls never cross
    const isCaller = this.nodeId < id;
    if (isCaller && !peer.link && this.createConnection && Date.now() >= peer.retryAt && this.peers.size <= this.maxPeers) {
      const link = this.createLink(id, peer, Math.random().toString(36).slice(2));
      this.attach(link, link.connection.createDataChannel("weave"));
      this.addStep(link, async () => {
        await link.connection.setLocalDescription();
        this.sendDescription(link);
      });
    }
  }

  private receiveSignal({ from, session, description, candidate }: SignalMessage): void {
    if (!this.createConnection) return;
    if (description?.type === "offer") {
      if (from >= this.nodeId) return;
      this.meet(from);
      const peer = this.peers.get(from)!;
      if (peer.link) this.closeLink(peer.link);
      const link = this.createLink(from, peer, session);
      link.connection.ondatachannel = ({ channel }) => this.attach(link, channel);
      this.addStep(link, async () => {
        await link.connection.setRemoteDescription(description as RTCSessionDescriptionInit);
        await link.connection.setLocalDescription();
        this.sendDescription(link);
      });
      return;
    }

    const link = this.peers.get(from)?.link;
    if (!link || link.session !== session) return;
    if (description) {
      this.addStep(link, () => link.connection.setRemoteDescription(description as RTCSessionDescriptionInit));
    } else if (candidate) {
      // A wrong candidate does not prevent the connection: others may work
      this.addStep(link, () => link.connection.addIceCandidate(candidate).catch(() => {}));
    }
  }

  private createLink(id: NodeId, peer: Peer, session: string): Link {
    const connection = this.createConnection!({ iceServers: this.iceServers });
    const link: Link = {
      peer: id,
      session,
      connection,
      channel: null,
      isOpen: false,
      partial: "",
      steps: Promise.resolve(),
      timer: undefined
    };
    peer.link = link;
    this.closeAfter(link, this.connectTimeoutMs);
    connection.onicecandidate = ({ candidate }) => {
      if (candidate) this.addStep(link, async () => this.signal(link, { candidate: candidate.toJSON() }));
    };
    connection.onconnectionstatechange = () => {
      const state = connection.connectionState;
      if (state === "failed" || state === "closed") this.closeLink(link);
      else if (link.isOpen && state === "disconnected") this.closeAfter(link, CUT_MS);
      else if (link.isOpen && state === "connected") clearTimeout(link.timer);
    };
    return link;
  }

  private attach(link: Link, channel: RTCDataChannel): void {
    link.channel = channel;
    const opened = (): void => {
      link.isOpen = true;
      clearTimeout(link.timer);
    };
    channel.onopen = opened;
    channel.onclose = () => this.closeLink(link);
    channel.onmessage = ({ data }) => this.receiveDirect(link, data);
    if (channel.readyState === "open") opened();
  }

  private addStep(link: Link, step: () => Promise<void>): void {
    link.steps = link.steps
      .then(() => (this.peers.get(link.peer)?.link === link ? step() : undefined))
      .catch(() => this.closeLink(link));
  }

  private sendDescription(link: Link): void {
    const { type, sdp } = link.connection.localDescription!;
    this.signal(link, { description: { type, sdp } });
  }

  private signal(link: Link, content: Pick<SignalMessage, "description" | "candidate">): void {
    const { room, nodeId: from } = this;
    this.relay.send({ type: "SIGNAL", room, from, to: link.peer, session: link.session, ...content });
  }

  private closeAfter(link: Link, delayMs: number): void {
    clearTimeout(link.timer);
    link.timer = setTimeout(() => this.closeLink(link), delayMs);
  }

  /** Goes back to the relay for this peer, and tries again later. */
  private closeLink(link: Link): void {
    const peer = this.peers.get(link.peer);
    if (peer?.link !== link) return;
    this.release(link);
    peer.link = null;
    peer.retryAt = Date.now() + this.retryMs;
    if (!link.isOpen) return;

    if (peer.isOffRelay || !this.isRelayOnline) {
      this.peers.delete(link.peer); // Nothing is left to reach it
      this.deliver({ type: "PRESENCE_BYE", room: this.room, from: link.peer });
    }
    this.emitStatus(); // Also makes the app sync: what was on its way is lost
  }

  private release(link: Link): void {
    clearTimeout(link.timer);
    const { channel, connection } = link;
    connection.onicecandidate = connection.onconnectionstatechange = connection.ondatachannel = null;
    if (channel) channel.onopen = channel.onclose = channel.onmessage = null;
    // Closing the channel first sends what is still waiting, such as the message of a peer that leaves
    channel?.close();
    setTimeout(() => connection.close(), 500);
  }

  // --- Relay ---

  private relayStatusChanged(online: boolean): void {
    this.isRelayOnline = online;
    if (!online) {
      for (const [id, { link }] of this.peers) {
        if (link?.isOpen) continue;
        if (link) this.release(link);
        this.peers.delete(id);
      }
    }
    this.emitStatus();
  }

  /** The relay has lost a peer: either it has left, or only its connection to the relay was cut. */
  private checkStillThere(peer: Peer, link: Link): void {
    const since = Date.now();
    peer.isOffRelay = true;
    setTimeout(() => {
      if (peer.lastDirectAt <= since) this.closeLink(link);
    }, SILENCE_MS);
  }

  private emitStatus(): void {
    const online = this.isRelayOnline || this.directPeers > 0;
    for (const handler of this.statusHandlers) handler(online);
  }
}
