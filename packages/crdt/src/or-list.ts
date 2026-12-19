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
 * Observed-Remove Ordered List CRDT (politique Remove-Wins, clés d'ordre fractionnaires).
 * Supporte push, insert, remove et mutations imbriquées sans conflit.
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

  /** Retourne les valeurs visibles dans l'ordre déterministe. */
  value(): T[] {
    return this.sortedActiveEntries().map((e) => e.item.value() as T);
  }

  /** Retourne les éléments visibles avec leur `id` stable (clé de réconciliation DOM) et leur nœud CRDT. */
  items(): ORListItemView<T>[] {
    return this.sortedActiveEntries().map((e) => ({
      id: e.id,
      value: e.item.value() as T,
      node: e.item
    }));
  }

  /** Retourne le nombre d'éléments visibles (hors tombstones). */
  count(): number {
    let n = 0;
    for (const entry of this.entries.values()) {
      if (!entry.deleted) n++;
    }
    return n;
  }

  /** Accède au nœud CRDT interne d'un item (même s'il a été supprimé) par son `id`. */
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

  /** Ajoute un élément en fin de liste et retourne l'id créé + le delta minimal. */
  push(initialValue: T, clock: HLC): { id: string; delta: ORListState } {
    return this.insert(this.count(), initialValue, clock);
  }

  /** Insère un élément à l'index demandé et retourne l'id créé + le delta minimal. */
  insert(index: number, initialValue: T, clock: HLC): { id: string; delta: ORListState } {
    const active = this.sortedActiveEntries();
    const clamped = Math.max(0, Math.min(index, active.length));
    const before = clamped > 0 ? active[clamped - 1]!.orderKey : null;
    const after = clamped < active.length ? active[clamped]!.orderKey : null;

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

  /** Marque un élément comme supprimé (tombstone Remove-Wins) et retourne le delta minimal. */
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

  /** Enveloppe un delta d'un item enfant dans un delta ORList valide (ex. vote sur une note). */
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

  /** Fusionne un état ou delta distant (supporte les deltas arrivés dans le désordre). */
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

      // Politique Remove-Wins monotone : une suppression reste supprimée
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
