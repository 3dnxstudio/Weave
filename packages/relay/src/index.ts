import type { WireMessage } from "@weave/crdt";

export interface RelayConfig {
  port: number;
  host?: string;
}

export interface RoomBroadcaster {
  broadcast(room: string, message: WireMessage, excludeNodeId?: string): void;
}

/**
 * Schema-blind WebSocket relay server placeholder (see ticket M3-A1 in docs/07-dev-plan-m3.md).
 * The relay routes WireMessage payloads strictly by `room` without knowing any app schema.
 */
export function describeRelay(config: RelayConfig): string {
  const host = config.host ?? "127.0.0.1";
  return `ws://${host}:${config.port}`;
}
