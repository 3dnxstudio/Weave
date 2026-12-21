import type { CRDTMapState, CRDTState, ORListEntryState, ORListState } from "./types.js";
import { isDeleted } from "./join.js";
import { isUntouched } from "./versions.js";

/**
 * Summary of a document, to find out what differs from another one without sending it: a hash for each field, and
 * several for a list, whose items are spread between them. Two peers that hold the same thing have the same one.
 */
export type StateDigest = Record<string, string | string[]>;

/** Parts of a document that a peer asks for: whole fields, or the groups of a list whose hashes differ. */
export type Wanted = Record<string, true | { of: number; groups: number[] }>;

/** Items behind a hash: a single change sends this many of them. */
const GROUP_SIZE = 8;
const MAX_GROUPS = 1024;

/** 53 bits (cyrb53): enough to tell apart the versions of a document, not to resist someone who looks for a collision. */
function hash(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    a = Math.imul(a ^ unit, 2654435761);
    b = Math.imul(b ^ unit, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** Same text for the same value, whatever the order in which its fields were written. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join()}]`;
  if (typeof value !== "object" || value === null) return JSON.stringify(value) ?? "null";
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stable(record[key])}`).join()}}`;
}

/** Leaves out what nobody has changed: it is not the same in two versions of a program. */
function textOf(state: CRDTState, now: number): string {
  const others = state.others?.length ? state.others.map((other) => textOf(other, now)).join("|") : "";
  switch (state.kind) {
    case "crdt-map": {
      const fields = Object.keys(state.fields).filter((key) => !isBlank(state.fields[key]!)).sort();
      return `map{${fields.map((key) => `${JSON.stringify(key)}:${textOf(state.fields[key]!, now)}`).join()}}${others}`;
    }
    case "or-list":
      return `list{${Object.keys(state.entries).sort().map((id) => textOfEntry(state.entries[id]!, now)).join()}}${others}`;
    case "pn-counter":
      return `count${stable([state.pos, state.neg])}${others}`;
    case "lww":
      return `value${stable([state.value, state.clock, state.counted])}${others}`;
    default:
      return `text${stable(state.runs)}${others}`;
  }
}

/**
 * Time during which the content of a deleted item is kept, for someone who undoes it or was away. After that, each
 * peer drops it when it wants to: it does not count as a difference any more.
 */
export const KEEP_DELETED_MS = 24 * 60 * 60 * 1000;

/** `now` tells which deleted items are old. */
function textOfEntry({ id, orderKey, orderClock, item, deletedAt, restored }: ORListEntryState, now: number): string {
  const isOld = isDeleted({ deletedAt, restored }) && deletedAt!.ts < now - KEEP_DELETED_MS;
  const content = isOld ? "" : textOf(item, now);
  return `${stable([id, orderKey, orderClock, deletedAt, restored])}${content}`;
}

const isBlank = (state: CRDTState): boolean =>
  !state.others?.length && (state.kind === "crdt-map" ? Object.values(state.fields).every(isBlank) : isUntouched(state));

/** Lists are compared item by item, unless something else is mixed with them. */
const isPlainList = (state: CRDTState | undefined): state is ORListState => state?.kind === "or-list" && !state.others?.length;

const groupOf = (id: string, count: number): number => parseInt(hash(id).slice(-6), 36) % count;

function groupsFor(size: number): number {
  let count = 1;
  while (count < MAX_GROUPS && count * GROUP_SIZE < size) count *= 2;
  return count;
}

/** Items of each group. */
function spread(list: ORListState, count: number): ORListEntryState[][] {
  const groups: ORListEntryState[][] = Array.from({ length: count }, () => []);
  for (const entry of Object.values(list.entries)) groups[groupOf(entry.id, count)]!.push(entry);
  return groups;
}

/** Empty for an empty group. */
const hashOfGroup = (entries: ORListEntryState[], now: number): string =>
  entries.length === 0 ? "" : hash(entries.map((entry) => textOfEntry(entry, now)).sort().join());

export function digestOf(state: CRDTMapState, now: number): StateDigest {
  const digest: StateDigest = {};
  for (const [field, value] of Object.entries(state.fields)) {
    if (isPlainList(value)) digest[field] = spread(value, groupsFor(Object.keys(value.entries).length)).map((group) => hashOfGroup(group, now));
    else if (!isBlank(value)) digest[field] = hash(textOf(value, now));
  }
  return digest;
}

/** A single hash for the whole document. */
export const hashOfDigest = (digest: StateDigest): string => hash(stable(digest));

const mapOf = (fields: Record<string, CRDTState>): CRDTMapState => ({ kind: "crdt-map", fields });
const listOf = (entries: ORListEntryState[]): ORListState => ({
  kind: "or-list",
  entries: Object.fromEntries(entries.map((entry) => [entry.id, entry]))
});

/** What this document has where another one differs, and what it wants to see of the other one. */
export function compareWith(state: CRDTMapState, digest: StateDigest, now: number): { state: CRDTMapState; want: Wanted } {
  const fields: Record<string, CRDTState> = {};
  const want: Wanted = {};
  for (const field of new Set([...Object.keys(state.fields), ...Object.keys(digest)])) {
    const own = state.fields[field];
    const theirs = Object.hasOwn(digest, field) ? digest[field] : undefined;
    if (isPlainList(own) && typeof theirs !== "string") {
      const hashes = theirs ?? [""];
      const groups = spread(own, hashes.length);
      const different = hashes.flatMap((each, i) => (each === hashOfGroup(groups[i]!, now) ? [] : [i]));
      const entries = different.flatMap((i) => groups[i]!);
      const wanted = different.filter((i) => hashes[i] !== "");
      if (entries.length > 0) fields[field] = listOf(entries);
      if (wanted.length > 0) want[field] = { of: hashes.length, groups: wanted };
      continue;
    }
    const isKnown = own !== undefined && !isBlank(own);
    if (isKnown && theirs === hash(textOf(own, now))) continue;
    if (isKnown) fields[field] = own;
    if (theirs !== undefined && !(Array.isArray(theirs) && theirs.every((each) => each === ""))) want[field] = true;
  }
  return { state: mapOf(fields), want };
}

/** The parts of this document that another one wants, without those that it has just shown to have already. */
export function pickWanted(state: CRDTMapState, want: Wanted, shown: CRDTMapState, now: number): CRDTMapState {
  const fields: Record<string, CRDTState> = {};
  for (const [field, wanted] of Object.entries(want)) {
    const own = state.fields[field];
    const theirs = Object.hasOwn(shown.fields, field) ? shown.fields[field] : undefined;
    if (!own) continue;
    if (wanted === true || !isPlainList(own)) {
      if (!isBlank(own) && !(theirs && textOf(theirs, now) === textOf(own, now))) fields[field] = own;
      continue;
    }
    const groups = new Set(wanted.groups);
    const known = isPlainList(theirs) ? theirs.entries : {};
    const entries = Object.values(own.entries).filter(
      (entry) => groups.has(groupOf(entry.id, wanted.of)) && !(Object.hasOwn(known, entry.id) && textOfEntry(known[entry.id]!, now) === textOfEntry(entry, now))
    );
    if (entries.length > 0) fields[field] = listOf(entries);
  }
  return mapOf(fields);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isGroupCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_GROUPS;

export const isDigest = (value: unknown): value is StateDigest =>
  isRecord(value) &&
  Object.values(value).every(
    (each) => typeof each === "string" || (Array.isArray(each) && isGroupCount(each.length) && each.every((one) => typeof one === "string"))
  );

export const isWanted = (value: unknown): value is Wanted =>
  isRecord(value) &&
  Object.values(value).every(
    (each) => each === true || (isRecord(each) && isGroupCount(each.of) && Array.isArray(each.groups) && each.groups.every(Number.isInteger))
  );
