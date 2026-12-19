import type { AppSchema, NodeId, PeerState, SyncTransport } from "@weave/crdt";

export interface CreateAppOptions {
  name: string;
  room: string;
  nodeId?: NodeId;
  schema: AppSchema;
  transport?: SyncTransport;
}

export interface NetworkStatus {
  online: boolean;
  latencyMs: number;
  pendingOps: number;
}

export interface WeaveAppInstance {
  readonly name: string;
  readonly room: string;
  readonly nodeId: NodeId;
  readonly peers: readonly PeerState[];
  readonly network: NetworkStatus;
  destroy(): void;
}
