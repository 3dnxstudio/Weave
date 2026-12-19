import { CRDTMap } from "./crdt-map.js";
import { LWWRegister } from "./lww.js";
import { ORList } from "./or-list.js";
import { PNCounter } from "./pn-counter.js";
import type { CRDTFieldSchema, CRDTNode } from "./types.js";

/** Construit récursivement un arbre de primitives CRDT à partir d'un schéma compilé. */
export function createNodeFromSchema(schema: CRDTFieldSchema): CRDTNode {
  switch (schema.kind) {
    case "lww":
      return new LWWRegister(schema.initial);
    case "pn-counter":
      return new PNCounter(schema.initial);
    case "crdt-map":
      return new CRDTMap(schema.fields, createNodeFromSchema);
    case "or-list":
      return new ORList(schema.item, createNodeFromSchema);
  }
}
