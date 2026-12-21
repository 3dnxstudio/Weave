import { compareHLC, maxHLC, ZERO_HLC } from "./hlc.js";
import type { CRDTState, HLC, NodeId, ORListEntryState } from "./types.js";

/**
 * Combines two states or deltas of the same field: merging the result into a replica gives the same
 * outcome as merging `a` then `b`. Lets a batch of writes travel as a single delta.
 */
export function joinStates<T extends CRDTState>(a: T, b: T): T;
export function joinStates(a: CRDTState, b: CRDTState): CRDTState {
  if (a.kind === b.kind && !a.others && !b.others) return joinSame(a, b);

  // Two versions of a program: the kinds are joined one by one, and none replaces another
  const kinds = new Map<CRDTState["kind"], CRDTState>();
  for (const { others = [], ...own } of [a, b]) {
    for (const state of [own as CRDTState, ...others]) {
      const same = kinds.get(state.kind);
      kinds.set(state.kind, same ? joinSame(same, state) : state);
    }
  }
  const [first, ...others] = kinds.values();
  return others.length > 0 ? { ...first!, others } : first!;
}

function joinSame(a: CRDTState, b: CRDTState): CRDTState {
  if (a.kind === "lww" && b.kind === "lww") {
    return compareHLC(b.clock, a.clock) > 0 ? b : a;
  }
  if (a.kind === "pn-counter" && b.kind === "pn-counter") {
    return { ...a, initial: Math.max(a.initial, b.initial), pos: joinTotals(a.pos, b.pos), neg: joinTotals(a.neg, b.neg) };
  }
  if (a.kind === "rga-text" && b.kind === "rga-text") {
    return { kind: "rga-text", runs: [...a.runs, ...b.runs] };
  }
  if (a.kind === "crdt-map" && b.kind === "crdt-map") {
    return { kind: "crdt-map", fields: joinRecords(a.fields, b.fields, joinStates) };
  }
  if (a.kind === "or-list" && b.kind === "or-list") {
    return { kind: "or-list", entries: joinRecords(a.entries, b.entries, joinEntries) };
  }
  throw new Error(`Cannot join a '${a.kind}' state with a '${b.kind}' state.`);
}

/** True when the position of `candidate` replaces the one of `current`. A never-moved item has no clock. */
export function isLaterPosition(
  candidate: Pick<ORListEntryState, "orderClock">,
  current: Pick<ORListEntryState, "orderClock">
): boolean {
  return compareHLC(candidate.orderClock ?? ZERO_HLC, current.orderClock ?? ZERO_HLC) > 0;
}

/** A deletion wins over anything concurrent, except an undo of this very deletion. */
export function isDeleted({ deletedAt, restored }: { deletedAt: HLC | null; restored?: HLC }): boolean {
  return deletedAt !== null && (!restored || compareHLC(deletedAt, restored) > 0);
}

function joinEntries(a: ORListEntryState, b: ORListEntryState): ORListEntryState {
  const { orderKey, orderClock } = isLaterPosition(b, a) ? b : a;
  const deletedAt = a.deletedAt && b.deletedAt ? maxHLC(a.deletedAt, b.deletedAt) : (a.deletedAt ?? b.deletedAt);
  const restored = a.restored && b.restored ? maxHLC(a.restored, b.restored) : (a.restored ?? b.restored);
  return {
    id: a.id,
    orderKey,
    ...(orderClock && { orderClock }),
    item: joinStates(a.item, b.item),
    deleted: isDeleted({ deletedAt, restored }),
    deletedAt,
    ...(restored && { restored })
  };
}

function joinTotals(a: Record<NodeId, number>, b: Record<NodeId, number>): Record<NodeId, number> {
  return joinRecords(a, b, Math.max);
}

function joinRecords<T>(a: Record<string, T>, b: Record<string, T>, join: (x: T, y: T) => T): Record<string, T> {
  const out = { ...a };
  for (const [key, value] of Object.entries(b)) {
    out[key] = Object.hasOwn(a, key) ? join(a[key]!, value) : value;
  }
  return out;
}
