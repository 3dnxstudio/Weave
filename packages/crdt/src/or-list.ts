import { formatHLC, maxHLC } from "./hlc.js";
import { isLaterPosition } from "./join.js";
import { generateOrderKey } from "./order-key.js";
import { CRDTMap, type NodeBuilder } from "./crdt-map.js";
import { LWWRegister } from "./lww.js";
import { PNCounter } from "./pn-counter.js";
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
  deleted: boolean;
  deletedAt: HLC | null;
}

export interface ORListItemView<T = unknown> {
  id: string;
  value: T;
  node: CRDTNode;
}

/**
 * Observed-Remove Ordered List CRDT (Remove-Wins policy + base-62 fractional order keys).
 * Supports conflict-free push, insert, move, remove, and nested field mutations.
 */
export class ORList<T = unknown> implements CRDTNode<T[], ORListState> {
  readonly kind = "or-list" as const;
  private readonly itemSchema: CRDTFieldSchema;
  private readonly buildNode: NodeBuilder;
  private readonly entries = new Map<string, InternalEntry>();

  constructor(itemSchema: CRDTFieldSchema, buildNode: NodeBuilder) {
    this.itemSchema = itemSchema;
    this.buildNode = buildNode;
  }

  private sortedActiveEntries(): InternalEntry[] {
    const active: InternalEntry[] = [];
    for (const entry of this.entries.values()) {
      if (!entry.deleted) active.push(entry);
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
      if (!entry.deleted) n++;
    }
    return n;
  }

  /** Looks up the internal child CRDT node by item ID (even if tombstoned). */
  getEntryNode(id: string): CRDTNode | undefined {
    return this.entries.get(id)?.item;
  }

  state(): ORListState {
    const entries: Record<string, ORListEntryState> = {};
    for (const [id, entry] of this.entries.entries()) {
      entries[id] = this.entryState(entry, entry.item.state());
    }
    return { kind: "or-list", entries };
  }

  private entryState(entry: InternalEntry, item: CRDTState): ORListEntryState {
    return {
      id: entry.id,
      orderKey: entry.orderKey,
      ...(entry.orderClock && { orderClock: { ...entry.orderClock } }),
      item,
      deleted: entry.deleted,
      deletedAt: entry.deletedAt ? { ...entry.deletedAt } : null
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
      deleted: false,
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
    if (!entry || entry.deleted) return null;

    const others = this.sortedActiveEntries();
    const from = others.indexOf(entry);
    others.splice(from, 1);
    const to = Math.max(0, Math.min(Math.trunc(index), others.length));
    if (to === from) return null;

    entry.orderKey = this.orderKeyAt(others, to, formatHLC(clock));
    entry.orderClock = { ...clock };
    // Only the position travels: fields of an object item are not repeated
    const unchanged = entry.item instanceof CRDTMap;
    return this.entryDelta(entry, unchanged ? { kind: "crdt-map", fields: {} } : entry.item.state());
  }

  /** Marks an item as deleted (monotonic Remove-Wins tombstone) and returns the minimal delta. */
  remove(id: string, clock: HLC): ORListState | null {
    const entry = this.entries.get(id);
    if (!entry || entry.deleted) return null;
    entry.deleted = true;
    entry.deletedAt = { ...clock };
    return this.entryDelta(entry, entry.item.state());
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
        itemNode.merge(remoteEntry.item);
        local = {
          id: remoteEntry.id,
          orderKey: remoteEntry.orderKey,
          ...(remoteEntry.orderClock && { orderClock: { ...remoteEntry.orderClock } }),
          item: itemNode,
          deleted: remoteEntry.deleted,
          deletedAt: remoteEntry.deletedAt ? { ...remoteEntry.deletedAt } : null
        };
        this.entries.set(id, local);
        changed = true;
        continue;
      }

      if (local.item.merge(remoteEntry.item)) {
        changed = true;
      }

      if (remoteEntry.orderClock && isLaterPosition(remoteEntry, local)) {
        local.orderKey = remoteEntry.orderKey;
        local.orderClock = { ...remoteEntry.orderClock };
        changed = true;
      }

      // Monotonic Remove-Wins policy: once deleted, stays deleted
      if (remoteEntry.deleted) {
        if (!local.deleted) {
          local.deleted = true;
          changed = true;
        }
        if (remoteEntry.deletedAt) {
          const nextDeletedAt = local.deletedAt
            ? maxHLC(local.deletedAt, remoteEntry.deletedAt)
            : { ...remoteEntry.deletedAt };
          if (
            !local.deletedAt ||
            nextDeletedAt.ts !== local.deletedAt.ts ||
            nextDeletedAt.count !== local.deletedAt.count ||
            nextDeletedAt.node !== local.deletedAt.node
          ) {
            local.deletedAt = nextDeletedAt;
            changed = true;
          }
        }
      }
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
