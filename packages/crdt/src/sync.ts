import { compareWith, digestOf, hashOfDigest, isDigest, isWanted, pickWanted, type StateDigest, type Wanted } from "./digest.js";
import type { CRDTMapState, NodeId, WireMessage } from "./types.js";

type SyncMessage = Extract<WireMessage, { type: "SYNC_REQ" | "SYNC_RES" | "SYNC_HAVE" }>;
type Content = SyncMessage extends infer M ? (M extends SyncMessage ? Omit<M, "room" | "from" | "hlc"> : never) : never;

/** What the synchronization needs from the document. */
export interface SyncHost {
  readonly nodeId: NodeId;
  /** Changes with the content. */
  readonly revision: number;
  state(): CRDTMapState;
  /** Merges what comes from another peer. */
  merge(state: CRDTMapState): void;
  /** Sends these parts of the document to everyone, like a change made here. */
  share(state: CRDTMapState): void;
  send(message: Content): void;
  now(): number;
}

/** Lets peers answer a newcomer one after the other. The clock belongs to whoever runs the document. */
export interface SyncTurns {
  /** Time left to each one, before the next. */
  ms: number;
  /** Runs something later. Returns what cancels it. */
  later(run: () => void, ms: number): () => void;
}

interface Waiting {
  digest: StateDigest;
  cancel: () => void;
  /** Someone else has answered, and something still differs. */
  isAnswered: boolean;
}

const NOTHING: CRDTMapState = { kind: "crdt-map", fields: {} };
/** Longer than the 2 s between two presence messages. */
const PEER_TTL_MS = 6000;
const MAX_DELAY_MS = 3000;
const isEmpty = (record: object): boolean => Object.keys(record).length === 0;

/**
 * Brings documents to the same content by exchanging only what differs.
 *
 * 1. A peer that joins, or comes back, sends the digest of what it has (`SYNC_REQ`).
 * 2. The first of the others, by identifier, answers with what differs, and asks for the rest (`SYNC_RES`).
 * 3. The newcomer sends to everyone what they lack (`DELTA`), and tells what it has now (`SYNC_HAVE`).
 * 4. The others, who were waiting, have nothing to do if it is the same thing. Otherwise, or if nobody has
 *    answered, they take their turn.
 *
 * Peers with a version up to 0.15 send and expect whole documents: they get them.
 */
export class Synchronizer {
  private readonly host: SyncHost;
  /** Without it, everyone answers at once. */
  private readonly turns: SyncTurns | undefined;
  private readonly peers = new Map<NodeId, number>();
  private readonly waiting = new Map<NodeId, Waiting>();
  /** Peers asked directly: what they lack is for them only. */
  private readonly asked = new Set<NodeId>();
  private cache: { revision: number; digest: StateDigest; at: number } | null = null;

  constructor(host: SyncHost, turns?: SyncTurns) {
    this.host = host;
    this.turns = turns;
  }

  /** Asks everyone for what is missing here. */
  request(): void {
    this.host.send({ type: "SYNC_REQ", state: NOTHING, digest: this.digest() });
  }

  stop(): void {
    for (const { cancel } of this.waiting.values()) cancel();
    this.waiting.clear();
    this.peers.clear();
    this.asked.clear();
  }

  /** Follows who is there. Called for every message, whatever it says. */
  see(message: WireMessage): void {
    if (message.type !== "PRESENCE_BYE") {
      this.peers.set(message.from, this.host.now());
      return;
    }
    this.peers.delete(message.from);
    this.forget(message.from);
  }

  receive(message: SyncMessage): void {
    const { from } = message;
    if ("to" in message && message.to !== undefined && message.to !== this.host.nodeId) return;
    if (message.type === "SYNC_REQ") {
      this.host.merge(message.state);
      if (message.digest === undefined) this.host.send({ type: "SYNC_RES", to: from, state: this.host.state() });
      else if (isDigest(message.digest)) this.answerInTurn(from, message.digest, message.to !== undefined);
    } else if (message.type === "SYNC_RES") {
      this.host.merge(message.state);
      if (message.want === undefined) this.updateFormerVersion(message.state);
      else if (isWanted(message.want)) this.goOn(from, message.want, message.state);
    } else {
      const waiting = this.waiting.get(from);
      if (waiting && message.hash === hashOfDigest(this.digest())) this.forget(from);
      else if (waiting) waiting.isAnswered = true;
    }
  }

  private digest(): StateDigest {
    const { revision } = this.host;
    const now = this.host.now();
    // Even without any change, what was deleted gets old
    if (this.cache?.revision !== revision || now - this.cache.at > 60_000) this.cache = { revision, digest: digestOf(this.host.state(), now), at: now };
    return this.cache.digest;
  }

  private forget(peer: NodeId): void {
    this.waiting.get(peer)?.cancel();
    this.waiting.delete(peer);
  }

  /** Number of peers that answer before this one. */
  private placeInQueue(requester: NodeId): number {
    const since = this.host.now() - PEER_TTL_MS;
    let place = 0;
    for (const [id, seenAt] of this.peers) {
      if (seenAt < since) this.peers.delete(id);
      else if (id !== requester && id < this.host.nodeId) place++;
    }
    return place;
  }

  private answerInTurn(to: NodeId, digest: StateDigest, isForMe: boolean): void {
    this.forget(to);
    const delay = isForMe || !this.turns ? 0 : Math.min(this.placeInQueue(to) * this.turns.ms, MAX_DELAY_MS);
    if (!this.turns || delay === 0) {
      this.answer(to, digest);
      return;
    }
    const cancel = this.turns.later(() => {
      const waiting = this.waiting.get(to);
      this.waiting.delete(to);
      if (!waiting?.isAnswered) return this.answer(to, digest);
      // Its digest is out of date: starts again from here, with this peer only
      this.asked.add(to);
      this.host.send({ type: "SYNC_REQ", to, state: NOTHING, digest: this.digest() });
    }, delay);
    this.waiting.set(to, { digest, cancel, isAnswered: false });
  }

  private answer(to: NodeId, digest: StateDigest): void {
    const { state, want } = compareWith(this.host.state(), digest, this.host.now());
    if (isEmpty(state.fields) && isEmpty(want)) return; // Both have the same thing
    this.host.send({ type: "SYNC_RES", to, state, want });
  }

  /** After an answer: gives what the other one lacks, and lets those who wait know where this peer is. */
  private goOn(from: NodeId, want: Wanted, shown: CRDTMapState): void {
    const wasAsked = this.asked.delete(from);
    const parts = pickWanted(this.host.state(), want, shown, this.host.now());
    if (!isEmpty(parts.fields)) {
      if (wasAsked) this.host.send({ type: "SYNC_RES", to: from, state: parts, want: {} });
      else this.host.share(parts);
    }
    if (!wasAsked && this.turns) this.host.send({ type: "SYNC_HAVE", hash: hashOfDigest(this.digest()) });
  }

  /** It has sent all it has, and knows nothing of what is here. */
  private updateFormerVersion(shown: CRDTMapState): void {
    const { state } = compareWith(this.host.state(), digestOf(shown, this.host.now()), this.host.now());
    if (!isEmpty(state.fields)) this.host.share(state);
  }
}
