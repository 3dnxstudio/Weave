import type { HLC, NodeId } from "./types.js";

/** Sentinelle minimale strictement inférieure à toute horloge réelle */
export const ZERO_HLC: Readonly<HLC> = Object.freeze({ ts: 0, count: 0, node: "" });

/** Crée une horloge logique hybride initiale pour un pair donné. */
export function createHLC(node: NodeId, now: number = Date.now()): HLC {
  return { ts: now, count: 0, node };
}

/** Avance l'horloge locale lors d'un événement local (garantit la monotonie stricte). */
export function tickHLC(local: HLC, now: number = Date.now()): HLC {
  if (now > local.ts) {
    return { ts: now, count: 0, node: local.node };
  }
  return { ts: local.ts, count: local.count + 1, node: local.node };
}

/** Met à jour l'horloge locale à la réception d'un message distant. */
export function receiveHLC(local: HLC, remote: HLC, now: number = Date.now()): HLC {
  const maxTs = Math.max(local.ts, remote.ts, now);
  if (maxTs === local.ts && maxTs === remote.ts) {
    return { ts: maxTs, count: Math.max(local.count, remote.count) + 1, node: local.node };
  }
  if (maxTs === local.ts) {
    return { ts: maxTs, count: local.count + 1, node: local.node };
  }
  if (maxTs === remote.ts) {
    return { ts: maxTs, count: remote.count + 1, node: local.node };
  }
  return { ts: maxTs, count: 0, node: local.node };
}

/**
 * Comparaison totale stricte entre deux horloges HLC.
 * Retourne < 0 si a < b, > 0 si a > b, 0 uniquement si strictement identiques.
 */
export function compareHLC(a: HLC, b: HLC): number {
  if (a.ts !== b.ts) return a.ts - b.ts;
  if (a.count !== b.count) return a.count - b.count;
  if (a.node === b.node) return 0;
  return a.node < b.node ? -1 : 1;
}

/** Retourne la plus grande des deux horloges HLC. */
export function maxHLC(a: HLC, b: HLC): HLC {
  return compareHLC(a, b) >= 0 ? a : b;
}

/** Formate une horloge HLC en chaîne lexicographiquement ordonnée (ex. clé d'item). */
export function formatHLC(hlc: HLC): string {
  const ts = String(Math.max(0, Math.trunc(hlc.ts))).padStart(15, "0");
  const count = String(Math.max(0, Math.trunc(hlc.count))).padStart(6, "0");
  return `${ts}-${count}-${hlc.node}`;
}
