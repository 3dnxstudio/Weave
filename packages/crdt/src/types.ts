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
  | { type: "DELTA"; room: string; from: NodeId; hlc: HLC; patch: unknown }
  | { type: "SYNC_REQ"; room: string; from: NodeId; digest: Record<string, unknown> }
  | { type: "SYNC_RES"; room: string; from: NodeId; to: NodeId; state: unknown }
  | { type: "PRESENCE"; room: string; from: NodeId; data: Record<string, unknown>; ttlMs: number }
  | { type: "PRESENCE_BYE"; room: string; from: NodeId };

/** Abstraction de transport (VirtualBus, BroadcastChannel, WebSocket, WebRTC) */
export interface SyncTransport {
  connect(room: string, nodeId: NodeId): void;
  send(message: WireMessage): void;
  onMessage(handler: (message: WireMessage) => void): () => void;
  disconnect(): void;
}
