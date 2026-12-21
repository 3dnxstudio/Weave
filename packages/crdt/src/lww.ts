import { compareHLC, ZERO_HLC } from "./hlc.js";
import type { CRDTNode, HLC, LWWRegisterState } from "./types.js";

/** What a register takes over from another kind of value, which has no clock. */
interface Inherited {
  value: unknown;
  /** Total of a counter, without its initial value. */
  counted?: number;
  /** For a text: when the last page that typed in it was opened. */
  since?: number;
}

/**
 * Last-Write-Wins Register ordered by Hybrid Logical Clock (HLC).
 * Mathematically commutative, associative, and idempotent.
 */
export class LWWRegister<T = unknown> implements CRDTNode<T, LWWRegisterState<T>> {
  readonly kind = "lww" as const;
  private _value: T;
  private _clock: HLC;
  private _counted: number | undefined;
  private inherited: Inherited | null = null;

  constructor(initialValue: T, clock: HLC = ZERO_HLC) {
    this._value = initialValue;
    this._clock = { ...clock };
  }

  static fromState<T>(state: LWWRegisterState<T>): LWWRegister<T> {
    const register = new LWWRegister(state.value, state.clock);
    register._counted = state.counted;
    return register;
  }

  value(): T {
    return this.inherited && !this.isWrittenSince(this.inherited) ? (this.inherited.value as T) : this._value;
  }

  /** What a new write must come after to be the one that counts. */
  lastWrite(): HLC {
    const since = this.inherited?.since ?? 0;
    return since > this._clock.ts ? { ts: since, count: 0, node: "" } : this.clock();
  }

  /** Shows this value until someone writes the register. */
  inherit(from: Inherited): void {
    this.inherited = from;
  }

  private isWrittenSince({ since = 0 }: Inherited): boolean {
    return this._clock.ts > 0 && this._clock.ts >= since;
  }

  clock(): HLC {
    return { ...this._clock };
  }

  state(): LWWRegisterState<T> {
    return {
      kind: "lww",
      value: this._value,
      clock: { ...this._clock },
      ...(this._counted !== undefined && { counted: this._counted })
    };
  }

  /** Applies a local write if its clock is strictly newer than the current clock. */
  set(value: T, clock: HLC): LWWRegisterState<T> | null {
    if (compareHLC(clock, this._clock) <= 0) {
      return null;
    }
    this._value = value;
    this._clock = { ...clock };
    this._counted = this.inherited?.counted;
    return this.state();
  }

  /** Merges a remote state or delta. Returns true if the local register changed. */
  merge(remote: LWWRegisterState<T>): boolean {
    if (compareHLC(remote.clock, this._clock) <= 0) {
      return false;
    }
    this._value = remote.value;
    this._clock = { ...remote.clock };
    this._counted = remote.counted;
    return true;
  }
}
