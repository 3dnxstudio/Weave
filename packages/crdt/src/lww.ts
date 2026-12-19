import { compareHLC, ZERO_HLC } from "./hlc.js";
import type { CRDTNode, HLC, LWWRegisterState } from "./types.js";

/**
 * Last-Write-Wins Register ordered by Hybrid Logical Clock (HLC).
 * Mathematically commutative, associative, and idempotent.
 */
export class LWWRegister<T = unknown> implements CRDTNode<T, LWWRegisterState<T>> {
  readonly kind = "lww" as const;
  private _value: T;
  private _clock: HLC;

  constructor(initialValue: T, clock: HLC = ZERO_HLC) {
    this._value = initialValue;
    this._clock = { ...clock };
  }

  static fromState<T>(state: LWWRegisterState<T>): LWWRegister<T> {
    return new LWWRegister(state.value, state.clock);
  }

  value(): T {
    return this._value;
  }

  clock(): HLC {
    return { ...this._clock };
  }

  state(): LWWRegisterState<T> {
    return {
      kind: "lww",
      value: this._value,
      clock: { ...this._clock }
    };
  }

  /** Applies a local write if its clock is strictly newer than the current clock. */
  set(value: T, clock: HLC): LWWRegisterState<T> | null {
    if (compareHLC(clock, this._clock) <= 0) {
      return null;
    }
    this._value = value;
    this._clock = { ...clock };
    return this.state();
  }

  /** Merges a remote state or delta. Returns true if the local register changed. */
  merge(remote: LWWRegisterState<T>): boolean {
    if (compareHLC(remote.clock, this._clock) <= 0) {
      return false;
    }
    this._value = remote.value;
    this._clock = { ...remote.clock };
    return true;
  }
}
