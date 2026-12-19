/** Identifiant unique d'un pair (onglet / appareil) */
export type NodeId = string;

/** Horloge logique hybride (ordre total strict et déterministe) */
export interface HLC {
  ts: number;
  count: number;
  node: NodeId;
}

/** Familles de CRDT inférées par le compilateur Weave */
export type CRDTFieldSchema =
  | { kind: "lww"; initial: unknown }
  | { kind: "pn-counter"; initial: number }
  | { kind: "crdt-map"; fields: Record<string, CRDTFieldSchema> }
  | { kind: "or-list"; item: CRDTFieldSchema };

/** États sérialisables des 4 primitives CRDT (utilisés aussi comme deltas) */
export interface LWWRegisterState<T = unknown> {
  kind: "lww";
  value: T;
  clock: HLC;
}

export interface PNCounterState {
  kind: "pn-counter";
  initial: number;
  pos: Record<NodeId, number>;
  neg: Record<NodeId, number>;
}

export interface CRDTMapState {
  kind: "crdt-map";
  fields: Record<string, CRDTState>;
}

export interface ORListEntryState {
  id: string;
  orderKey: string;
  item: CRDTState;
  deleted: boolean;
  deletedAt: HLC | null;
}

export interface ORListState {
  kind: "or-list";
  entries: Record<string, ORListEntryState>;
}

export type CRDTState =
  | LWWRegisterState<unknown>
  | PNCounterState
  | CRDTMapState
  | ORListState;

/** Contrat commun à toute primitive CRDT */
export interface CRDTNode<TValue = unknown, TState extends CRDTState = CRDTState> {
  readonly kind: TState["kind"];
  value(): TValue;
  state(): TState;
  merge(remote: TState): boolean;
}

/** Schéma complet d'une application Weave compilée */
export interface AppSchema {
  shared: Record<string, CRDTFieldSchema>;
  local: Record<string, unknown>;
  presence: Record<string, unknown>;
}

/** État public d'un pair dans la room */
export interface PeerState {
  id: NodeId;
  name: string;
  color: string;
  presence: Record<string, unknown>;
  lastSeen: number;
}

/** Messages échangés sur le protocole réseau Weave */
export type WireMessage =
  | { type: "DELTA"; room: string; from: NodeId; hlc: HLC; patch: CRDTMapState }
  | { type: "SYNC_REQ"; room: string; from: NodeId; hlc: HLC; state: CRDTMapState }
  | { type: "SYNC_RES"; room: string; from: NodeId; to: NodeId; hlc: HLC; state: CRDTMapState }
  | { type: "PRESENCE"; room: string; from: NodeId; data: Record<string, unknown>; ttlMs: number }
  | { type: "PRESENCE_BYE"; room: string; from: NodeId };

/** Abstraction de transport (VirtualBus, BroadcastChannel, WebSocket, WebRTC) */
export interface SyncTransport {
  connect(room: string, nodeId: NodeId): void;
  send(message: WireMessage): void;
  onMessage(handler: (message: WireMessage) => void): () => void;
  disconnect(): void;
}
