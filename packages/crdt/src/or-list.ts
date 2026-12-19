import { formatHLC, maxHLC } from "./hlc.js";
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
 * Supports conflict-free push, insert, remove, and nested field mutations.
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
      entries[id] = {
        id: entry.id,
        orderKey: entry.orderKey,
        item: entry.item.state(),
        deleted: entry.deleted,
        deletedAt: entry.deletedAt ? { ...entry.deletedAt } : null
      };
    }
    return { kind: "or-list", entries };
  }

  /** Appends an item to the list and returns its generated ID and minimal delta. */
  push(initialValue: T, clock: HLC): { id: string; delta: ORListState } {
    return this.insert(this.count(), initialValue, clock);
  }

  /** Inserts an item at the given index and returns its generated ID and minimal delta. */
  insert(index: number, initialValue: T, clock: HLC): { id: string; delta: ORListState } {
    const active = this.sortedActiveEntries();
    const clamped = Math.max(0, Math.min(index, active.length));
    const before = clamped > 0 ? active[clamped - 1]!.orderKey : null;
    // Concurrent inserts can collide on the same key (their order then comes from the item ID).
    // Nothing fits inside such a group, so land right after it rather than past later items.
    let next = clamped;
    while (next < active.length && active[next]!.orderKey === before) next++;
    const after = next < active.length ? active[next]!.orderKey : null;

    const id = formatHLC(clock);
    const orderKey = generateOrderKey(before, after, id);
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

    return {
      id,
      delta: {
        kind: "or-list",
        entries: {
          [id]: {
            id,
            orderKey,
            item: itemDelta,
            deleted: false,
            deletedAt: null
          }
        }
      }
    };
  }

  /** Marks an item as deleted (monotonic Remove-Wins tombstone) and returns the minimal delta. */
  remove(id: string, clock: HLC): ORListState | null {
    const entry = this.entries.get(id);
    if (!entry || entry.deleted) return null;
    entry.deleted = true;
    entry.deletedAt = { ...clock };

    return {
      kind: "or-list",
      entries: {
        [id]: {
          id: entry.id,
          orderKey: entry.orderKey,
          item: entry.item.state(),
          deleted: true,
          deletedAt: { ...clock }
        }
      }
    };
  }

  /** Wraps a child item delta into a valid ORList delta (e.g. upvoting a single note). */
  wrapItemDelta(id: string, childDelta: CRDTState): ORListState | null {
    const entry = this.entries.get(id);
    if (!entry) return null;
    return {
      kind: "or-list",
      entries: {
        [id]: {
          id: entry.id,
          orderKey: entry.orderKey,
          item: childDelta,
          deleted: entry.deleted,
          deletedAt: entry.deletedAt ? { ...entry.deletedAt } : null
        }
      }
    };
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
