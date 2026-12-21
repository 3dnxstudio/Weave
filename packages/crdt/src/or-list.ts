import { compareHLC, formatHLC, maxHLC, ZERO_HLC } from "./hlc.js";
import { isDeleted, isLaterPosition } from "./join.js";
import { generateOrderKey } from "./order-key.js";
import { CRDTMap, type NodeBuilder } from "./crdt-map.js";
import { LWWRegister } from "./lww.js";
import { PNCounter } from "./pn-counter.js";
import { mergeKinds, NO_OTHERS, stateWith, type OtherKinds } from "./versions.js";
import type {
  CRDTFieldSchema,
  CRDTNode,
  CRDTState,
  HLC,
  NodeId,
  ORListEntryState,
  ORListState
} from "./types.js";

interface InternalEntry {
  id: string;
  orderKey: string;
  orderClock?: HLC;
  item: CRDTNode;
  /** What the item held when the items of this list were of another kind. */
  others?: OtherKinds;
  /** Deleted long ago: only the mark of its deletion is left. */
  isEmptied?: boolean;
  deletedAt: HLC | null;
  restored?: HLC;
}

/** Clock of the item at `index` of the initial content of a list. Earlier than any real one. */
const initialClock = (index: number): HLC => ({ ts: 0, count: index + 1, node: "" });

/** Identity of this item. The same on every peer: nobody added it. */
export const initialItemId = (index: number): string => formatHLC(initialClock(index));

export interface ORListItemView<T = unknown> {
  id: string;
  value: T;
  node: CRDTNode;
}

/** Returns a copy of `remote` if it is later than `local`. */
function later(local: HLC | null | undefined, remote: HLC | null | undefined): HLC | null {
  return remote && (!local || compareHLC(remote, local) > 0) ? { ...remote } : null;
}

/**
 * Observed-Remove Ordered List CRDT (Remove-Wins policy + base-62 fractional order keys).
 * Supports conflict-free push, insert, move, remove, restore, and nested field mutations.
 */
export class ORList<T = unknown> implements CRDTNode<T[], ORListState> {
  readonly kind = "or-list" as const;
  private readonly itemSchema: CRDTFieldSchema;
  private readonly buildNode: NodeBuilder;
  private readonly entries = new Map<string, InternalEntry>();
  private readonly initialIds: ReadonlySet<string>;

  constructor(itemSchema: CRDTFieldSchema, buildNode: NodeBuilder, initial: readonly unknown[] = []) {
    this.itemSchema = itemSchema;
    this.buildNode = buildNode;
    initial.forEach((value, index) => this.push(value as T, initialClock(index)));
    this.initialIds = new Set(this.entries.keys());
  }

  private sortedActiveEntries(): InternalEntry[] {
    const active: InternalEntry[] = [];
    for (const entry of this.entries.values()) {
      if (!isDeleted(entry)) active.push(entry);
    }
    active.sort((a, b) => {
      if (a.orderKey !== b.orderKey) return a.orderKey < b.orderKey ? -1 : 1;
      if (a.id === b.id) return 0;
      return a.id < b.id ? -1 : 1;
    });
    return active;
  }

  /** Returns visible item values in deterministic order. */
  value(): T[] {
    return this.sortedActiveEntries().map((e) => e.item.value() as T);
  }

  /** Returns visible items along with their stable `$id` (DOM reconciliation key) and child CRDT node. */
  items(): ORListItemView<T>[] {
    return this.sortedActiveEntries().map((e) => ({
      id: e.id,
      value: e.item.value() as T,
      node: e.item
    }));
  }

  /** Returns the number of visible items (excluding tombstones). */
  count(): number {
    let n = 0;
    for (const entry of this.entries.values()) {
      if (!isDeleted(entry)) n++;
    }
    return n;
  }

  /** True if this item exists and is not deleted. */
  has(id: string): boolean {
    const entry = this.entries.get(id);
    return entry !== undefined && !isDeleted(entry);
  }

  /** Looks up the internal child CRDT node by item ID (even if tombstoned). */
  getEntryNode(id: string): CRDTNode | undefined {
    return this.entries.get(id)?.item;
  }

  state(): ORListState {
    const entries: Record<string, ORListEntryState> = {};
    for (const [id, entry] of this.entries.entries()) {
      entries[id] = this.entryState(entry, stateWith(entry.item, entry.others ?? NO_OTHERS));
    }
    return { kind: "or-list", entries };
  }

  private entryState(entry: InternalEntry, content: CRDTState): ORListEntryState {
    const item: CRDTState = entry.isEmptied && content.kind === "crdt-map" ? { kind: "crdt-map", fields: {} } : content;
    return {
      id: entry.id,
      orderKey: entry.orderKey,
      ...(entry.orderClock && { orderClock: { ...entry.orderClock } }),
      item,
      deleted: isDeleted(entry),
      deletedAt: entry.deletedAt ? { ...entry.deletedAt } : null,
      ...(entry.restored && { restored: { ...entry.restored } })
    };
  }

  private entryDelta(entry: InternalEntry, item: CRDTState): ORListState {
    return { kind: "or-list", entries: { [entry.id]: this.entryState(entry, item) } };
  }

  /** Picks an order key landing at `index` among `active` (sorted, visible entries). */
  private orderKeyAt(active: InternalEntry[], index: number, tieBreaker: string): string {
    const before = index > 0 ? active[index - 1]!.orderKey : null;
    // Concurrent inserts can collide on the same key (their order then comes from the item ID).
    // Nothing fits inside such a group, so land right after it rather than past later items.
    let next = index;
    while (next < active.length && active[next]!.orderKey === before) next++;
    const after = next < active.length ? active[next]!.orderKey : null;
    return generateOrderKey(before, after, tieBreaker);
  }

  /** Appends an item to the list and returns its generated ID and minimal delta. */
  push(initialValue: T, clock: HLC): { id: string; delta: ORListState } {
    return this.insert(this.count(), initialValue, clock);
  }

  /** Inserts an item at the given index and returns its generated ID and minimal delta. */
  insert(index: number, initialValue: T, clock: HLC): { id: string; delta: ORListState } {
    const active = this.sortedActiveEntries();
    const clamped = Math.max(0, Math.min(index, active.length));

    const id = formatHLC(clock);
    const orderKey = this.orderKeyAt(active, clamped, id);
    const itemNode = this.buildNode(this.itemSchema);
    const itemDelta = this.initializeItemNode(itemNode, initialValue, clock, clock.node);

    const entry: InternalEntry = {
      id,
      orderKey,
      item: itemNode,
      deletedAt: null
    };
    this.entries.set(id, entry);

    return { id, delta: this.entryDelta(entry, itemDelta) };
  }

  /**
   * Moves an item so that it ends up at `index`, and returns the minimal delta (`null` if it is already
   * there). The item keeps its ID and its node, so concurrent edits of its fields are preserved. When
   * two peers move the same item, the latest move wins.
   */
  move(id: string, index: number, clock: HLC): ORListState | null {
    const entry = this.entries.get(id);
    if (!entry || isDeleted(entry)) return null;

    const others = this.sortedActiveEntries();
    const from = others.indexOf(entry);
    others.splice(from, 1);
    const to = Math.max(0, Math.min(Math.trunc(index), others.length));
    if (to === from) return null;

    return this.setPosition(id, this.orderKeyAt(others, to, formatHLC(clock)), clock);
  }

  /** Latest time at which the place or the presence of an item was decided. A new decision must come later. */
  lastDecision(id: string): HLC | undefined {
    const { orderClock, deletedAt, restored } = this.entries.get(id) ?? {};
    return [orderClock, deletedAt, restored].reduce<HLC | undefined>((a, b) => (b ? (a ? maxHLC(a, b) : b) : a), undefined);
  }

  /** Order key of an item, and when it was moved there (`ZERO_HLC` if never). */
  position(id: string): { value: string; clock: HLC } | null {
    const entry = this.entries.get(id);
    return entry && !isDeleted(entry) ? { value: entry.orderKey, clock: { ...(entry.orderClock ?? ZERO_HLC) } } : null;
  }

  /** Moves an item to an order key it had before, and returns the minimal delta. */
  setPosition(id: string, orderKey: string, clock: HLC): ORListState | null {
    const entry = this.entries.get(id);
    if (!entry || isDeleted(entry)) return null;
    entry.orderKey = orderKey;
    entry.orderClock = { ...clock };
    // Only the position travels: fields of an object item are not repeated
    const unchanged = entry.item instanceof CRDTMap;
    return this.entryDelta(entry, unchanged ? { kind: "crdt-map", fields: {} } : entry.item.state());
  }

  /** Marks an item as deleted (Remove-Wins tombstone) and returns the minimal delta. */
  remove(id: string, clock: HLC): ORListState | null {
    const entry = this.entries.get(id);
    if (!entry || isDeleted(entry)) return null;
    entry.deletedAt = { ...clock };
    return this.entryDelta(entry, entry.item.state());
  }

  /**
   * Undoes the deletion made at `deletion`, and returns the minimal delta. The item comes back with its ID
   * and everything that happened to it meanwhile. Returns `null` if it was deleted again by someone else.
   */
  restore(id: string, deletion: HLC): ORListState | null {
    const entry = this.entries.get(id);
    if (!entry?.deletedAt || !isDeleted(entry) || compareHLC(entry.deletedAt, deletion) !== 0) return null;
    entry.restored = { ...deletion };
    return this.entryDelta(entry, entry.item.state());
  }

  /**
   * Forgets the items deleted more than `olderThanMs` ago, and returns their number. Deleted items are
   * otherwise kept forever. A peer that has been away for longer, and still has one of them, brings it back:
   * choose a duration longer than anyone stays offline.
   */
  compactTombstones(olderThanMs: number, now: number = Date.now()): number {
    let forgotten = 0;
    for (const entry of this.entries.values()) {
      if (!isDeleted(entry) || entry.deletedAt!.ts >= now - olderThanMs) continue;
      if (this.initialIds.has(entry.id)) continue; // It would be back the next time the app starts
      this.entries.delete(entry.id);
      forgotten++;
    }
    return forgotten;
  }

  /**
   * Drops the content of the items deleted more than `olderThanMs` ago, and returns their number. The mark of the
   * deletion stays. Those deleted by `keep` are left alone: it can still undo it, and would bring them back empty.
   */
  dropDeletedContent(olderThanMs: number, now: number, keep: NodeId): number {
    let dropped = 0;
    for (const entry of this.entries.values()) {
      if (entry.isEmptied || !isDeleted(entry) || entry.deletedAt!.ts >= now - olderThanMs || entry.deletedAt!.node === keep) continue;
      entry.item = this.buildNode(this.itemSchema);
      delete entry.others;
      entry.isEmptied = true;
      dropped++;
    }
    return dropped;
  }

  /** Wraps a child item delta into a valid ORList delta (e.g. upvoting a single note). */
  wrapItemDelta(id: string, childDelta: CRDTState): ORListState | null {
    const entry = this.entries.get(id);
    return entry ? this.entryDelta(entry, childDelta) : null;
  }

  /** Merges a remote state or delta (handles out-of-order item deltas safely). */
  merge(remote: ORListState): boolean {
    let changed = false;

    for (const [id, remoteEntry] of Object.entries(remote.entries)) {
      let local = this.entries.get(id);
      if (!local) {
        const itemNode = this.buildNode(this.itemSchema);
        const { others } = mergeKinds(itemNode, NO_OTHERS, remoteEntry.item);
        local = {
          id: remoteEntry.id,
          orderKey: remoteEntry.orderKey,
          ...(remoteEntry.orderClock && { orderClock: { ...remoteEntry.orderClock } }),
          item: itemNode,
          ...(others.length > 0 && { others }),
          deletedAt: later(null, remoteEntry.deletedAt),
          ...(remoteEntry.restored && { restored: { ...remoteEntry.restored } })
        };
        this.entries.set(id, local);
        changed = true;
        continue;
      }

      const merged = mergeKinds(local.item, local.others ?? NO_OTHERS, remoteEntry.item);
      if (merged.others.length > 0) local.others = merged.others;
      if (merged.changed) {
        changed = true;
        delete local.isEmptied;
      }

      if (remoteEntry.orderClock && isLaterPosition(remoteEntry, local)) {
        local.orderKey = remoteEntry.orderKey;
        local.orderClock = { ...remoteEntry.orderClock };
        changed = true;
      }

      // Both only go forward, whatever the order in which deletions and their undo arrive
      const deletedAt = later(local.deletedAt, remoteEntry.deletedAt);
      const restored = later(local.restored, remoteEntry.restored);
      if (deletedAt) local.deletedAt = deletedAt;
      if (restored) local.restored = restored;
      if (deletedAt || restored) changed = true;
    }

    return changed;
  }

  private initializeItemNode(
    node: CRDTNode,
    value: unknown,
    clock: HLC,
    nodeId: NodeId
  ): CRDTState {
    if (node instanceof LWWRegister) {
      return node.set(value, clock) ?? node.state();
    }
    if (node instanceof PNCounter && typeof value === "number") {
      const diff = value - node.value();
      return (diff !== 0 ? node.add(diff, nodeId) : null) ?? node.state();
    }
    if (node instanceof CRDTMap && value && typeof value === "object" && !Array.isArray(value)) {
      return node.applyInitialObject(value as Record<string, unknown>, clock, nodeId);
    }
    return node.state();
  }
}
