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

export type NodeBuilder = (schema: CRDTFieldSchema) => CRDTNode;

/**
 * CRDT Map structurée : chaque champ est un CRDT indépendant fusionné champ par champ.
 */
export class CRDTMap implements CRDTNode<Record<string, unknown>, CRDTMapState> {
  readonly kind = "crdt-map" as const;
  private readonly schema: Record<string, CRDTFieldSchema>;
  private readonly fields = new Map<string, CRDTNode>();
  private readonly buildNode: NodeBuilder;

  constructor(schema: Record<string, CRDTFieldSchema>, buildNode: NodeBuilder) {
    this.schema = schema;
    this.buildNode = buildNode;
    for (const [key, fieldSchema] of Object.entries(schema)) {
      this.fields.set(key, buildNode(fieldSchema));
    }
  }

  get<T extends CRDTNode = CRDTNode>(key: string): T {
    const node = this.fields.get(key);
    if (!node) {
      throw new Error(`Champ CRDTMap inconnu : '${key}'`);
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
      out[key] = node.state();
    }
    return { kind: "crdt-map", fields: out };
  }

  /** Écrit un champ LWW et retourne le delta minimal correspondant. */
  setField(key: string, value: unknown, clock: HLC): CRDTMapState | null {
    const child = this.get(key);
    if (!(child instanceof LWWRegister)) {
      throw new Error(`Le champ '${key}' n'est pas un LWWRegister (kind='${child.kind}')`);
    }
    const delta = child.set(value, clock);
    if (!delta) return null;
    return { kind: "crdt-map", fields: { [key]: delta } };
  }

  /** Incrémente/décrémente un champ PN-Counter et retourne le delta minimal. */
  addField(key: string, amount: number, nodeId: NodeId): CRDTMapState | null {
    const child = this.get(key);
    if (!(child instanceof PNCounter)) {
      throw new Error(`Le champ '${key}' n'est pas un PNCounter (kind='${child.kind}')`);
    }
    const delta = child.add(amount, nodeId);
    if (!delta) return null;
    return { kind: "crdt-map", fields: { [key]: delta } };
  }

  /** Initialise plusieurs champs d'un coup (ex. lors d'un push dans une ORList). */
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
      } else if (child instanceof CRDTMap && val && typeof val === "object" && !Array.isArray(val)) {
        deltaFields[key] = child.applyInitialObject(val as Record<string, unknown>, clock, nodeId);
      }
    }
    return { kind: "crdt-map", fields: deltaFields };
  }

  /** Fusionne un état/delta distant champ par champ. */
  merge(remote: CRDTMapState): boolean {
    let changed = false;
    for (const [key, remoteFieldState] of Object.entries(remote.fields)) {
      let child = this.fields.get(key);
      if (!child) {
        const fieldSchema = this.schema[key];
        if (!fieldSchema) continue;
        child = this.buildNode(fieldSchema);
        this.fields.set(key, child);
      }
      if (child.kind !== remoteFieldState.kind) {
        continue;
      }
      if (child.merge(remoteFieldState)) {
        changed = true;
      }
    }
    return changed;
  }
}
