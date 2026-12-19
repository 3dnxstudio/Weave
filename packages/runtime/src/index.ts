import type { CreateAppOptions, WeaveAppInstance } from "./types.js";

export * from "./types.js";

/** Crée une instance d'application Weave côté client (squelette J1). */
export function createApp(options: CreateAppOptions): WeaveAppInstance {
  const nodeId = options.nodeId ?? `peer-${Math.random().toString(36).slice(2, 8)}`;
  return {
    name: options.name,
    room: options.room,
    nodeId,
    peers: [],
    network: { online: true, latencyMs: 0, pendingOps: 0 },
    destroy() {
      options.transport?.disconnect();
    }
  };
}
