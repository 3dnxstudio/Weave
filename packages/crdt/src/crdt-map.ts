import type {
  CRDTFieldSchema,
  CRDTMapState,
  CRDTNode,
  CRDTState,
  HLC,
  NodeId
} from "./types.js";
import { LWWRegister } from "./lww.js";
import { PNCounter } from "./pn-counter.js";
import { RGAText } from "./rga-text.js";
import { keepUndeclared, mergeKinds, NO_OTHERS, stateWith, type OtherKinds } from "./versions.js";

export type NodeBuilder = (schema: CRDTFieldSchema) => CRDTNode;

/**
 * Structured CRDT Map: each field is an independent CRDT merged field-by-field.
 */
export class CRDTMap implements CRDTNode<Record<string, unknown>, CRDTMapState> {
  readonly kind = "crdt-map" as const;
  private readonly fields = new Map<string, CRDTNode>();
  /** What a field held when it was of another kind. */
  private readonly others = new Map<string, OtherKinds>();
  /** Fields that the program does not declare, or no longer. */
  private readonly undeclared = new Map<string, CRDTState>();

  constructor(schema: Record<string, CRDTFieldSchema>, buildNode: NodeBuilder) {
    for (const [key, fieldSchema] of Object.entries(schema)) {
      this.fields.set(key, buildNode(fieldSchema));
    }
  }

  get<T extends CRDTNode = CRDTNode>(key: string): T {
    const node = this.fields.get(key);
    if (!node) {
      throw new Error(`Unknown CRDTMap field: '${key}'`);
    }
    return node as T;
  }

  has(key: string): boolean {
    return this.fields.has(key);
  }

  keys(): string[] {
    return Array.from(this.fields.keys());
  }

  value(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, node] of this.fields.entries()) {
      out[key] = node.value();
    }
    return out;
  }

  state(): CRDTMapState {
    const out: Record<string, CRDTState> = {};
    for (const [key, node] of this.fields.entries()) {
      out[key] = stateWith(node, this.others.get(key) ?? NO_OTHERS);
    }
    for (const [key, state] of this.undeclared) out[key] = state;
    return { kind: "crdt-map", fields: out };
  }

  /** Writes an LWW field and returns the corresponding minimal delta. */
  setField(key: string, value: unknown, clock: HLC): CRDTMapState | null {
    const child = this.get(key);
    if (!(child instanceof LWWRegister)) {
      throw new Error(`Field '${key}' is not an LWWRegister (kind='${child.kind}')`);
    }
    const delta = child.set(value, clock);
    if (!delta) return null;
    return { kind: "crdt-map", fields: { [key]: delta } };
  }

  /** Increments or decrements a PN-Counter field and returns the minimal delta. */
  addField(key: string, amount: number, nodeId: NodeId): CRDTMapState | null {
    const child = this.get(key);
    if (!(child instanceof PNCounter)) {
      throw new Error(`Field '${key}' is not a PNCounter (kind='${child.kind}')`);
    }
    const delta = child.add(amount, nodeId);
    if (!delta) return null;
    return { kind: "crdt-map", fields: { [key]: delta } };
  }

  /** Initializes multiple fields at once (e.g. when pushing an object into an ORList). */
  applyInitialObject(values: Record<string, unknown>, clock: HLC, nodeId: NodeId): CRDTMapState {
    const deltaFields: Record<string, CRDTState> = {};
    for (const [key, val] of Object.entries(values)) {
      const child = this.fields.get(key);
      if (!child) continue;
      if (child instanceof LWWRegister) {
        const d = child.set(val, clock);
        if (d) deltaFields[key] = d;
      } else if (child instanceof PNCounter && typeof val === "number") {
        const diff = val - child.value();
        if (diff !== 0) {
          const d = child.add(diff, nodeId);
          if (d) deltaFields[key] = d;
        } else {
          deltaFields[key] = child.state();
        }
      } else if (child instanceof RGAText) {
        // Without author: nobody else can have typed in an object that is being created
        const edit = child.edit(null, child.ids(), String(val ?? ""), "");
        if (edit) deltaFields[key] = edit.delta;
      } else if (child instanceof CRDTMap && val && typeof val === "object" && !Array.isArray(val)) {
        deltaFields[key] = child.applyInitialObject(val as Record<string, unknown>, clock, nodeId);
      }
    }
    return { kind: "crdt-map", fields: deltaFields };
  }

  /** Merges a remote state or delta field-by-field. */
  merge(remote: CRDTMapState): boolean {
    let changed = false;
    for (const [key, remoteFieldState] of Object.entries(remote.fields)) {
      const child = this.fields.get(key);
      if (!child) {
        const kept = keepUndeclared(this.undeclared.get(key), remoteFieldState);
        if (!kept) continue;
        this.undeclared.set(key, kept);
        changed = true;
        continue;
      }
      const merged = mergeKinds(child, this.others.get(key) ?? NO_OTHERS, remoteFieldState);
      if (merged.others.length > 0) this.others.set(key, merged.others);
      if (merged.changed) changed = true;
    }
    return changed;
  }
}
