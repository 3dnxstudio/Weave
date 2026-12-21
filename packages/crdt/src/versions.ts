import { joinStates } from "./join.js";
import { LWWRegister } from "./lww.js";
import { PNCounter } from "./pn-counter.js";
import { RGAText } from "./rga-text.js";
import type { CRDTNode, CRDTState, LWWRegisterState, RGATextState } from "./types.js";

/**
 * A program changes, and the rooms it has already opened do not: what they hold may be of another kind than what
 * the program declares now, or have no declaration any more. Nothing of it is lost. It is kept as it is, saved and
 * sent with the rest, for the peers that still have the former version and for the day the declaration is back.
 */

/** An initial value, that nobody has changed: the one of the current program replaces it. */
export function isUntouched(state: CRDTState): boolean {
  switch (state.kind) {
    case "lww":
      return state.clock.ts === 0;
    case "pn-counter":
      return Object.keys(state.pos).length === 0 && Object.keys(state.neg).length === 0;
    case "rga-text":
      return state.runs.every((run) => run.site === "" && run.text !== undefined);
    case "crdt-map":
      return Object.keys(state.fields).length === 0; // Such as what travels when an item is only moved
    default:
      return false;
  }
}

/** Each one is a different kind, in the same order everywhere. */
export type OtherKinds = readonly CRDTState[];

export const NO_OTHERS: OtherKinds = [];

/** Joins two states that no node represents here, without repeating the characters of a text. */
function joinKept(a: CRDTState | undefined, b: CRDTState): CRDTState {
  return compact(a ? joinStates(a, b) : b);
}

/** Same thing for a field without declaration, whose kinds are all worth the same. Returns `null` if nothing is new. */
export function keepUndeclared(before: CRDTState | undefined, remote: CRDTState): CRDTState | null {
  const { others = [], ...own } = joinKept(before, remote);
  const [first, ...rest] = takeOver([own as CRDTState, ...others].filter((state) => !isUntouched(state)).sort(byKind));
  if (!first) return null;
  const joined = rest.length > 0 ? { ...first, others: rest } : first;
  return isChanged(before, joined) ? joined : null;
}

const byKind = (a: CRDTState, b: CRDTState): number => (a.kind < b.kind ? -1 : 1);

function compact(state: CRDTState): CRDTState {
  const others = state.others && { others: state.others.map(compact) };
  switch (state.kind) {
    case "rga-text": {
      const text = new RGAText();
      text.merge(state);
      return { ...text.state(), ...others };
    }
    case "crdt-map":
      return { ...state, fields: mapValues(state.fields, compact), ...others };
    case "or-list":
      return { ...state, entries: mapValues(state.entries, (entry) => ({ ...entry, item: compact(entry.item) })), ...others };
    default:
      return { ...state, ...others };
  }
}

const mapValues = <T, U>(record: Record<string, T>, change: (value: T) => U): Record<string, U> =>
  Object.fromEntries(Object.entries(record).map(([key, value]) => [key, change(value)]));

/** True if joining `after` has brought something. Joining twice the same thing gives the same text. */
const isChanged = (before: CRDTState | undefined, after: CRDTState): boolean =>
  JSON.stringify(before) !== JSON.stringify(after);

/** A text takes over what the register next to it holds. Done everywhere, so that all peers have the same one. */
function takeOver(states: CRDTState[]): CRDTState[] {
  const register = states.find((state) => state.kind === "lww");
  if (!register) return states;
  return states.flatMap((state): CRDTState[] => {
    if (state.kind !== "rga-text") return [state];
    const text = textOf(state, register);
    return text.isCopyOf(register) ? [] : [text.state()];
  });
}

function textOf(state: RGATextState, register: LWWRegisterState): RGAText {
  const text = new RGAText();
  text.merge(state);
  text.inherit(register);
  return text;
}

/** State of a node, with what the same place held as another kind. */
export function stateWith(node: CRDTNode, others: OtherKinds): CRDTState {
  if (others.length === 0) return node.state();
  const own = node.state();
  const rest = takeOver([own, ...others]).filter((state) => state.kind !== own.kind);
  if (own.kind !== "rga-text") return rest.length > 0 ? { ...own, others: rest } : own;
  return { ...own, others: [...others] };
}

/** Merges into `node` what has its kind, and keeps the rest with `others`. */
export function mergeKinds(
  node: CRDTNode,
  others: OtherKinds,
  remote: CRDTState
): { changed: boolean; others: OtherKinds } {
  if (remote.kind === node.kind && !remote.others && others.length === 0) return { changed: node.merge(remote), others };

  let changed = false;
  const kept = new Map(others.map((other) => [other.kind, other]));
  const { others: remoteOthers = [], ...own } = remote;
  for (const state of [own as CRDTState, ...remoteOthers]) {
    if (state.kind === node.kind) {
      changed = node.merge(state) || changed;
      continue;
    }
    if (isUntouched(state)) continue;
    const joined = joinKept(kept.get(state.kind), state);
    if (!isChanged(kept.get(state.kind), joined)) continue;
    kept.set(state.kind, joined);
    changed = true;
  }
  const next = Array.from(kept.values()).sort(byKind);
  if (changed) for (const other of next) inherit(node, other);
  return { changed, others: next };
}

/** The value goes on when only its kind changes: a counter that becomes a register keeps what it has counted. */
function inherit(node: CRDTNode, other: CRDTState): void {
  if (node instanceof RGAText && other.kind === "lww") node.inherit(other);
  if (node instanceof PNCounter && other.kind === "lww") node.inherit(other);
  if (node instanceof LWWRegister && other.kind === "pn-counter") {
    const counter = PNCounter.fromState(other);
    node.inherit({ value: counter.value(), counted: counter.counted() });
  }
  if (node instanceof LWWRegister && other.kind === "rga-text") {
    const text = textOf(other, node.state());
    node.inherit({ value: text.value(), since: text.lastSession() });
  }
}
