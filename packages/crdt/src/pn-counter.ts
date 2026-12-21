import type { CRDTNode, LWWRegisterState, NodeId, PNCounterState } from "./types.js";

/**
 * Positive-Negative Counter CRDT.
 * Supports += and -= with full commutativity, associativity, and idempotence.
 */
export class PNCounter implements CRDTNode<number, PNCounterState> {
  readonly kind = "pn-counter" as const;
  private readonly initial: number;
  private readonly pos: Record<NodeId, number>;
  private readonly neg: Record<NodeId, number>;
  /** Replaces the initial value, for a field that was a register before. */
  private base: number | undefined;

  constructor(initial: number = 0, pos: Record<NodeId, number> = {}, neg: Record<NodeId, number> = {}) {
    this.initial = initial;
    this.pos = { ...pos };
    this.neg = { ...neg };
  }

  static fromState(state: PNCounterState): PNCounter {
    return new PNCounter(state.initial, state.pos, state.neg);
  }

  value(): number {
    return (this.base ?? this.initial) + this.counted();
  }

  /** Everything added and subtracted so far. */
  counted(): number {
    let total = 0;
    for (const v of Object.values(this.pos)) total += v;
    for (const v of Object.values(this.neg)) total -= v;
    return total;
  }

  /** Goes on from the value of a register, without counting twice what it already included. */
  inherit({ value, clock, counted = 0 }: LWWRegisterState): void {
    if (clock.ts > 0 && typeof value === "number") this.base = value - counted;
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
   * Adds a signed delta for `node`.
   * Returns a minimal delta containing only the updated entry for this peer.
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

  /** Merges a remote state or delta via pointwise max per node. */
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
