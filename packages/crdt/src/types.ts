import type { StateDigest, Wanted } from "./digest.js";

/** Unique identifier of a peer (browser tab or device). */
export type NodeId = string;

/** Hybrid Logical Clock (strict, deterministic total order). */
export interface HLC {
  ts: number;
  count: number;
  node: NodeId;
}

/** CRDT field schema inferred by the Weave compiler. */
export type CRDTFieldSchema =
  | { kind: "lww"; initial: unknown }
  | { kind: "pn-counter"; initial: number }
  | { kind: "rga-text"; initial: string }
  | { kind: "crdt-map"; fields: Record<string, CRDTFieldSchema> }
  | { kind: "or-list"; item: CRDTFieldSchema; initial?: unknown[] };

/** What the same place held when the program declared it as something else (see `versions.ts`). */
interface WithOtherKinds {
  others?: CRDTState[];
}

/** Serializable state (and delta) representations of the CRDT primitives. */
export interface LWWRegisterState<T = unknown> extends WithOtherKinds {
  kind: "lww";
  value: T;
  clock: HLC;
  /** For a value written over a former counter: what it had counted, and that the value thus includes. */
  counted?: number;
}

export interface PNCounterState extends WithOtherKinds {
  kind: "pn-counter";
  initial: number;
  pos: Record<NodeId, number>;
  neg: Record<NodeId, number>;
}

/** Identity of a character: `seq` grows with each character, `site` tells who typed it. */
export type RGAId = [seq: number, site: string];

/**
 * Characters of one site whose `seq` follow each other, each one typed after the previous one, and the first
 * one after `left` (`null` for the start of the text). Has either a `text`, or a number of `deleted` ones.
 */
export interface RGARun {
  seq: number;
  site: string;
  left: RGAId | null;
  text?: string;
  deleted?: number;
}

export interface RGATextState extends WithOtherKinds {
  kind: "rga-text";
  runs: RGARun[];
}

export interface CRDTMapState extends WithOtherKinds {
  kind: "crdt-map";
  fields: Record<string, CRDTState>;
}

export interface ORListEntryState {
  id: string;
  orderKey: string;
  /** When `orderKey` was last changed by a move (LWW). Absent for an item that never moved. */
  orderClock?: HLC;
  item: CRDTState;
  /** Follows from the two clocks below. */
  deleted: boolean;
  /** Latest deletion. */
  deletedAt: HLC | null;
  /** Latest deletion that was undone: the item is there unless it has been deleted again since. */
  restored?: HLC;
}

export interface ORListState extends WithOtherKinds {
  kind: "or-list";
  entries: Record<string, ORListEntryState>;
}

export type CRDTState =
  | LWWRegisterState<unknown>
  | PNCounterState
  | RGATextState
  | CRDTMapState
  | ORListState;

/** Common contract shared by every CRDT primitive. */
export interface CRDTNode<TValue = unknown, TState extends CRDTState = CRDTState> {
  readonly kind: TState["kind"];
  value(): TValue;
  state(): TState;
  merge(remote: TState): boolean;
}

/** Full state schema emitted for a compiled Weave application. */
export interface AppSchema {
  shared: Record<string, CRDTFieldSchema>;
  local: Record<string, unknown>;
  presence: Record<string, unknown>;
}

/** Public ephemeral state of a remote peer in a room. */
export interface PeerState {
  id: NodeId;
  /** Person behind this peer, who may have several pages open. */
  user: string;
  name: string;
  color: string;
  presence: Record<string, unknown>;
  lastSeen: number;
  /** Its page is hidden: it still receives everything, but nothing moves there. */
  isAway?: boolean;
}

/** Messages exchanged over the Weave sync wire protocol. */
export type WireMessage =
  | { type: "DELTA"; room: string; from: NodeId; hlc: HLC; patch: CRDTMapState }
  /** Asks for what differs from `digest` (see `sync.ts`). Without it, `state` is everything the peer has. */
  | { type: "SYNC_REQ"; room: string; from: NodeId; to?: NodeId; hlc: HLC; state: CRDTMapState; digest?: StateDigest }
  | { type: "SYNC_RES"; room: string; from: NodeId; to: NodeId; hlc: HLC; state: CRDTMapState; want?: Wanted }
  /** Hash of what a peer has after an answer, for those who were about to give another one. */
  | { type: "SYNC_HAVE"; room: string; from: NodeId; hlc: HLC; hash: string }
  | { type: "PRESENCE"; room: string; from: NodeId; data: Record<string, unknown>; ttlMs: number }
  | { type: "PRESENCE_BYE"; room: string; from: NodeId }
  /** Puts two peers in touch for a direct connection (WebRTC). */
  | {
      type: "SIGNAL";
      room: string;
      from: NodeId;
      to: NodeId;
      /** Attempt this message belongs to. */
      session: string;
      description?: { type: string; sdp: string };
      candidate?: { candidate?: string; sdpMid?: string | null; sdpMLineIndex?: number | null };
    }
  /** Any of the others, which only the peers with the key of the room can read. */
  | { type: "ENCRYPTED"; room: string; from: NodeId; to?: NodeId; iv: string; data: string };

/** Pluggable transport abstraction (VirtualNetwork, BroadcastChannel, WebSocket, WebRTC). */
export interface SyncTransport {
  connect(room: string, nodeId: NodeId): void;
  send(message: WireMessage): void;
  onMessage(handler: (message: WireMessage) => void): () => void;
  /** Optional connectivity status hook (e.g. WebSocket open/close transitions). */
  onStatusChange?(handler: (online: boolean) => void): () => void;
  disconnect(): void;
}
