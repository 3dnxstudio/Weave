import { CRDTMap } from "./crdt-map.js";
import { createNodeFromSchema } from "./factory.js";
import { createHLC, receiveHLC, tickHLC } from "./hlc.js";
import { ORList } from "./or-list.js";
import type {
  CRDTFieldSchema,
  CRDTMapState,
  HLC,
  NodeId,
  SyncTransport,
  WireMessage
} from "./types.js";

export interface WeaveDocOptions {
  nodeId: NodeId;
  room: string;
  schema: Record<string, CRDTFieldSchema>;
  transport?: SyncTransport;
  /** Injectable physical clock (useful for simulating clock skew in tests). */
  now?: () => number;
}

export type DocListener = (source: "local" | "remote") => void;

/**
 * Shared Weave document: coordinates the root CRDTMap, Hybrid Logical Clock,
 * minimal delta emission, and 1-RTT bidirectional anti-entropy over a SyncTransport.
 */
export class WeaveDoc {
  readonly nodeId: NodeId;
  readonly room: string;
  readonly root: CRDTMap;

  private clock: HLC;
  private readonly now: () => number;
  private transport: SyncTransport | undefined;
  private unsubscribeTransport: (() => void) | undefined;
  private readonly listeners = new Set<DocListener>();

  constructor(options: WeaveDocOptions) {
    this.nodeId = options.nodeId;
    this.room = options.room;
    this.now = options.now ?? (() => Date.now());
    this.clock = createHLC(this.nodeId, this.now());
    this.root = new CRDTMap(options.schema, createNodeFromSchema);

    if (options.transport) {
      this.attachTransport(options.transport);
    }
  }

  /** Attaches (or replaces) the network transport and initiates a sync handshake. */
  attachTransport(transport: SyncTransport): void {
    this.detachTransport();
    this.transport = transport;
    this.unsubscribeTransport = transport.onMessage((msg) => this.handleMessage(msg));
    transport.connect(this.room, this.nodeId);
    this.requestSync();
  }

  detachTransport(): void {
    this.unsubscribeTransport?.();
    this.unsubscribeTransport = undefined;
    this.transport?.disconnect();
    this.transport = undefined;
  }

  subscribe(listener: DocListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getClock(): HLC {
    return { ...this.clock };
  }

  value(): Record<string, unknown> {
    return this.root.value();
  }

  state(): CRDTMapState {
    return this.root.state();
  }

  /** Triggers 1-RTT bidirectional anti-entropy sync (e.g. when coming back online). */
  requestSync(): void {
    if (!this.transport) return;
    const hlc = this.tick();
    this.transport.send({
      type: "SYNC_REQ",
      room: this.room,
      from: this.nodeId,
      hlc,
      state: this.state()
    });
  }

  /** Writes a root LWW field. */
  set(field: string, value: unknown): boolean {
    const hlc = this.tick();
    const delta = this.root.setField(field, value, hlc);
    if (!delta) return false;
    this.emitLocalDelta(delta, hlc);
    return true;
  }

  /** Increments or decrements a root PN-Counter field. */
  add(field: string, amount: number): boolean {
    const hlc = this.tick();
    const delta = this.root.addField(field, amount, this.nodeId);
    if (!delta) return false;
    this.emitLocalDelta(delta, hlc);
    return true;
  }

  /** Appends an item to a root ORList and returns its stable ID. */
  listPush<T>(field: string, item: T): string {
    const list = this.getList<T>(field);
    const hlc = this.tick();
    const { id, delta } = list.push(item, hlc);
    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: delta } }, hlc);
    return id;
  }

  /** Inserts an item at the specified index of a root ORList. */
  listInsert<T>(field: string, index: number, item: T): string {
    const list = this.getList<T>(field);
    const hlc = this.tick();
    const { id, delta } = list.insert(index, item, hlc);
    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: delta } }, hlc);
    return id;
  }

  /** Removes an item from a root ORList by its `itemId`. */
  listRemove(field: string, itemId: string): boolean {
    const list = this.getList(field);
    const hlc = this.tick();
    const delta = list.remove(itemId, hlc);
    if (!delta) return false;
    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: delta } }, hlc);
    return true;
  }

  /** Updates an LWW field on an object item inside a root ORList. */
  listSetItemField(field: string, itemId: string, itemField: string, value: unknown): boolean {
    const list = this.getList(field);
    const itemNode = list.getEntryNode(itemId);
    if (!(itemNode instanceof CRDTMap)) return false;

    const hlc = this.tick();
    const itemDelta = itemNode.setField(itemField, value, hlc);
    if (!itemDelta) return false;

    const listDelta = list.wrapItemDelta(itemId, itemDelta);
    if (!listDelta) return false;

    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: listDelta } }, hlc);
    return true;
  }

  /** Increments or decrements a PN-Counter field on an object item inside a root ORList. */
  listAddItemField(field: string, itemId: string, itemField: string, amount: number): boolean {
    const list = this.getList(field);
    const itemNode = list.getEntryNode(itemId);
    if (!(itemNode instanceof CRDTMap)) return false;

    const hlc = this.tick();
    const itemDelta = itemNode.addField(itemField, amount, this.nodeId);
    if (!itemDelta) return false;

    const listDelta = list.wrapItemDelta(itemId, itemDelta);
    if (!listDelta) return false;

    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: listDelta } }, hlc);
    return true;
  }

  /** Merges a remote state snapshot or delta directly into the document. */
  mergeState(remote: CRDTMapState): boolean {
    const changed = this.root.merge(remote);
    if (changed) {
      this.notify("remote");
    }
    return changed;
  }

  getList<T = unknown>(field: string): ORList<T> {
    const node = this.root.get(field);
    if (!(node instanceof ORList)) {
      throw new Error(`Field '${field}' is not an ORList (kind='${node.kind}')`);
    }
    return node as ORList<T>;
  }

  private tick(): HLC {
    this.clock = tickHLC(this.clock, this.now());
    return { ...this.clock };
  }

  private emitLocalDelta(patch: CRDTMapState, hlc: HLC): void {
    this.notify("local");
    this.transport?.send({
      type: "DELTA",
      room: this.room,
      from: this.nodeId,
      hlc,
      patch
    });
  }

  private handleMessage(message: WireMessage): void {
    if (message.room !== this.room || message.from === this.nodeId) return;

    if (message.type === "DELTA") {
      this.clock = receiveHLC(this.clock, message.hlc, this.now());
      this.mergeState(message.patch);
      return;
    }

    if (message.type === "SYNC_REQ") {
      this.clock = receiveHLC(this.clock, message.hlc, this.now());
      this.mergeState(message.state);
      const replyClock = this.tick();
      this.transport?.send({
        type: "SYNC_RES",
        room: this.room,
        from: this.nodeId,
        to: message.from,
        hlc: replyClock,
        state: this.state()
      });
      return;
    }

    if (message.type === "SYNC_RES") {
      if (message.to !== this.nodeId) return;
      this.clock = receiveHLC(this.clock, message.hlc, this.now());
      this.mergeState(message.state);
    }
  }

  private notify(source: "local" | "remote"): void {
    for (const listener of this.listeners) {
      listener(source);
    }
  }
}
