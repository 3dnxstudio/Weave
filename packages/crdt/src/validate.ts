import type { CRDTState, HLC, ORListEntryState, RGARun } from "./types.js";

/** Last date that JavaScript can represent. */
const MAX_TIME = 8.64e15;
/** Far above what a program can declare. Stops at what is only there to exhaust the memory. */
const MAX_DEPTH = 16;
/** Deleted characters travel as a number: a wrong one would create as many marks at once. */
const MAX_DELETED = 1_000_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value: unknown, max = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= max;
const isOrderKey = (value: unknown): boolean => typeof value === "string" && /^[0-9A-Za-z]+$/.test(value) && /[^0]/.test(value);

export function isHLC(value: unknown): value is HLC {
  return isRecord(value) && isCount(value.ts, MAX_TIME) && isCount(value.count) && typeof value.node === "string";
}

function isRun(run: unknown): run is RGARun {
  if (!isRecord(run) || !isCount(run.seq, MAX_TIME) || run.seq < 1 || typeof run.site !== "string") return false;
  const { left, text, deleted } = run;
  const isPlaced = left === null || (Array.isArray(left) && isCount(left[0]) && typeof left[1] === "string");
  return isPlaced && (typeof text === "string" ? deleted === undefined : text === undefined && isCount(deleted, MAX_DELETED));
}

const isTotals = (value: unknown): boolean =>
  isRecord(value) && Object.entries(value).every(([node, total]) => node !== "__proto__" && Number.isFinite(total) && (total as number) >= 0);

/** Keeps the parts of a record that `clean` accepts, without copying it when they all are. */
function cleanRecord<T>(record: Record<string, unknown>, clean: (value: unknown, key: string) => T | null): Record<string, T> {
  const entries = Object.entries(record).map(([key, value]) => [key, key === "__proto__" ? null : clean(value, key)] as const);
  if (entries.every(([key, value]) => value !== null && value === record[key])) return record as Record<string, T>;
  return Object.fromEntries(entries.filter((entry): entry is [string, T] => entry[1] !== null));
}

/**
 * Leaves out of a state what is not one: it comes from another peer, or from the storage of the browser, and
 * anything could be there. What is right around it is kept. Returns `null` if nothing is.
 */
export function cleanState(state: unknown, depth = 0): CRDTState | null {
  if (!isRecord(state) || depth > MAX_DEPTH) return null;
  let cleaned: CRDTState | null = null;
  switch (state.kind) {
    case "lww":
      if (isHLC(state.clock) && (state.counted === undefined || Number.isFinite(state.counted))) cleaned = state as unknown as CRDTState;
      break;
    case "pn-counter":
      if (Number.isFinite(state.initial) && isTotals(state.pos) && isTotals(state.neg)) cleaned = state as unknown as CRDTState;
      break;
    case "rga-text":
      if (Array.isArray(state.runs) && state.runs.every(isRun)) cleaned = state as unknown as CRDTState;
      break;
    case "crdt-map": {
      if (!isRecord(state.fields)) break;
      const fields = cleanRecord(state.fields, (field) => cleanState(field, depth + 1));
      cleaned = (fields === state.fields ? state : { ...state, fields }) as unknown as CRDTState;
      break;
    }
    case "or-list": {
      if (!isRecord(state.entries)) break;
      const entries = cleanRecord(state.entries, (entry, id) => cleanEntry(entry, id, depth));
      cleaned = (entries === state.entries ? state : { ...state, entries }) as unknown as CRDTState;
      break;
    }
  }
  if (!cleaned || cleaned.others === undefined) return cleaned;
  const before: unknown = cleaned.others;
  const others = (Array.isArray(before) ? before : []).map((other) => cleanState(other, depth + 1)).filter((other) => other !== null);
  return { ...cleaned, others };
}

function cleanEntry(entry: unknown, id: string, depth: number): ORListEntryState | null {
  if (!isRecord(entry) || entry.id !== id || !isOrderKey(entry.orderKey)) return null;
  if (entry.deletedAt !== null && !isHLC(entry.deletedAt)) return null;
  if (entry.orderClock !== undefined && !isHLC(entry.orderClock)) return null;
  if (entry.restored !== undefined && !isHLC(entry.restored)) return null;
  const item = cleanState(entry.item, depth + 1);
  if (!item) return null;
  return (item === entry.item ? entry : { ...entry, item }) as unknown as ORListEntryState;
}
