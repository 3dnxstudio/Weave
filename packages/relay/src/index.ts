import type { WireMessage } from "@weave/crdt";

export interface RelayConfig {
  port: number;
  host?: string;
}

export interface RoomBroadcaster {
  broadcast(room: string, message: WireMessage, excludeNodeId?: string): void;
}

/**
 * Squelette du micro-relais WebSocket aveugle (J3).
 * Le relais ne connaît aucun schéma métier : il route uniquement les WireMessage par `room`.
 */
export function describeRelay(config: RelayConfig): string {
  const host = config.host ?? "127.0.0.1";
  return `ws://${host}:${config.port}`;
}
