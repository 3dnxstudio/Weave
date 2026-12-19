import type { CRDTNode, NodeId, PNCounterState } from "./types.js";

/**
 * Positive-Negative Counter CRDT.
 * Supporte += et -= de façon commutative, associative et idempotente.
 */
export class PNCounter implements CRDTNode<number, PNCounterState> {
  readonly kind = "pn-counter" as const;
  private readonly initial: number;
  private readonly pos: Record<NodeId, number>;
  private readonly neg: Record<NodeId, number>;

  constructor(initial: number = 0, pos: Record<NodeId, number> = {}, neg: Record<NodeId, number> = {}) {
    this.initial = initial;
    this.pos = { ...pos };
    this.neg = { ...neg };
  }

  static fromState(state: PNCounterState): PNCounter {
    return new PNCounter(state.initial, state.pos, state.neg);
  }

  value(): number {
    let total = this.initial;
    for (const v of Object.values(this.pos)) total += v;
    for (const v of Object.values(this.neg)) total -= v;
    return total;
  }

  state(): PNCounterState {
    return {
      kind: "pn-counter",
      initial: this.initial,
      pos: { ...this.pos },
      neg: { ...this.neg }
    };
  }

  /**
   * Ajoute un delta signé (positif ou négatif) pour `node`.
   * Retourne un delta minimal contenant uniquement le compteur mis à jour pour ce pair.
   */
  add(delta: number, node: NodeId): PNCounterState | null {
    if (delta === 0 || !Number.isFinite(delta)) return null;
    if (delta > 0) {
      const next = (this.pos[node] ?? 0) + delta;
      this.pos[node] = next;
      return {
        kind: "pn-counter",
        initial: this.initial,
        pos: { [node]: next },
        neg: {}
      };
    }
    const next = (this.neg[node] ?? 0) + Math.abs(delta);
    this.neg[node] = next;
    return {
      kind: "pn-counter",
      initial: this.initial,
      pos: {},
      neg: { [node]: next }
    };
  }

  increment(node: NodeId, by: number = 1): PNCounterState | null {
    return this.add(Math.abs(by), node);
  }

  decrement(node: NodeId, by: number = 1): PNCounterState | null {
    return this.add(-Math.abs(by), node);
  }

  /** Fusionne un état ou delta distant par max point-à-point. */
  merge(remote: PNCounterState): boolean {
    let changed = false;
    for (const [node, remoteVal] of Object.entries(remote.pos)) {
      const localVal = this.pos[node] ?? 0;
      if (remoteVal > localVal) {
        this.pos[node] = remoteVal;
        changed = true;
      }
    }
    for (const [node, remoteVal] of Object.entries(remote.neg)) {
      const localVal = this.neg[node] ?? 0;
      if (remoteVal > localVal) {
        this.neg[node] = remoteVal;
        changed = true;
      }
    }
    return changed;
  }
}
