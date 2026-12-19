import { compareHLC, ZERO_HLC } from "./hlc.js";
import type { CRDTNode, HLC, LWWRegisterState } from "./types.js";

/**
 * Last-Write-Wins Register ordonné par horloge logique hybride (HLC).
 * Garanti commutatif, associatif et idempotent.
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

  /** Applique une écriture locale si son horloge est strictement plus récente. */
  set(value: T, clock: HLC): LWWRegisterState<T> | null {
    if (compareHLC(clock, this._clock) <= 0) {
      return null;
    }
    this._value = value;
    this._clock = { ...clock };
    return this.state();
  }

  /** Fusionne un état/delta distant. Retourne true si la valeur ou l'horloge a évolué. */
  merge(remote: LWWRegisterState<T>): boolean {
    if (compareHLC(remote.clock, this._clock) <= 0) {
      return false;
    }
    this._value = remote.value;
    this._clock = { ...remote.clock };
    return true;
  }
}
