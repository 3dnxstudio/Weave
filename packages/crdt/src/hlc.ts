import type { CRDTState, HLC, NodeId } from "./types.js";

/** Minimum sentinel strictly less than any real HLC timestamp. */
export const ZERO_HLC: Readonly<HLC> = Object.freeze({ ts: 0, count: 0, node: "" });

/** Creates an initial Hybrid Logical Clock for a given peer. */
export function createHLC(node: NodeId, now: number = Date.now()): HLC {
  return { ts: now, count: 0, node };
}

/** Advances the local clock on a local event (strictly monotonic even if wall time moves backward). */
export function tickHLC(local: HLC, now: number = Date.now()): HLC {
  if (now > local.ts) {
    return { ts: now, count: 0, node: local.node };
  }
  return { ts: local.ts, count: local.count + 1, node: local.node };
}

/** Above this difference, a remote clock is wrong rather than a little early. */
export const MAX_CLOCK_DRIFT_MS = 60 * 60 * 1000;

/**
 * Advances the local clock upon receiving a remote clock value. One that is far ahead is not followed: it would
 * be passed on to the whole room. What it wrote can still be changed (see `WeaveDoc.tickAfter`).
 */
export function receiveHLC(local: HLC, remote: HLC, now: number = Date.now()): HLC {
  if (remote.ts > now + MAX_CLOCK_DRIFT_MS) return tickHLC(local, now);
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
 * Strict total order comparison between two HLC clocks.
 * Returns < 0 if a < b, > 0 if a > b, and 0 only if strictly identical.
 */
export function compareHLC(a: HLC, b: HLC): number {
  if (a.ts !== b.ts) return a.ts - b.ts;
  if (a.count !== b.count) return a.count - b.count;
  if (a.node === b.node) return 0;
  return a.node < b.node ? -1 : 1;
}

/** Returns the greater of two HLC timestamps. */
export function maxHLC(a: HLC, b: HLC): HLC {
  return compareHLC(a, b) >= 0 ? a : b;
}

/** Returns the greatest HLC recorded anywhere inside a CRDT state or delta (`ZERO_HLC` if none). */
export function maxStateHLC(state: CRDTState): HLC {
  const own = maxOwnHLC(state);
  return state.others ? state.others.map(maxStateHLC).reduce(maxHLC, own) : own;
}

function maxOwnHLC(state: CRDTState): HLC {
  switch (state.kind) {
    case "lww":
      return state.clock;
    case "pn-counter":
    case "rga-text":
      return ZERO_HLC;
    case "crdt-map": {
      let max: HLC = ZERO_HLC;
      for (const field of Object.values(state.fields)) max = maxHLC(max, maxStateHLC(field));
      return max;
    }
    case "or-list": {
      let max: HLC = ZERO_HLC;
      for (const entry of Object.values(state.entries)) {
        max = maxHLC(max, maxStateHLC(entry.item));
        if (entry.deletedAt) max = maxHLC(max, entry.deletedAt);
        if (entry.orderClock) max = maxHLC(max, entry.orderClock);
      }
      return max;
    }
  }
}

/** Formats an HLC timestamp into a lexicographically sortable string key. */
export function formatHLC(hlc: HLC): string {
  const ts = String(Math.max(0, Math.trunc(hlc.ts))).padStart(15, "0");
  const count = String(Math.max(0, Math.trunc(hlc.count))).padStart(6, "0");
  return `${ts}-${count}-${hlc.node}`;
}
