import { CRDTMap } from "./crdt-map.js";
import { createNodeFromSchema } from "./factory.js";
import { compareHLC, createHLC, maxStateHLC, receiveHLC, tickHLC } from "./hlc.js";
import { joinStates } from "./join.js";
import { ORList } from "./or-list.js";
import { PNCounter } from "./pn-counter.js";
import { diffText, RGAText, type TextEdit } from "./rga-text.js";
import type {
  CRDTFieldSchema,
  CRDTMapState,
  HLC,
  NodeId,
  ORListState,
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

/** One slot of the target content passed to `WeaveDoc.listReplace()`. */
export type ListReplaceEntry = { keepId: string } | { value: unknown };

export type DocListener = (source: "local" | "remote") => void;

/**
 * Shared Weave document: coordinates the root CRDTMap, Hybrid Logical Clock,
 * minimal delta emission, and 1-RTT bidirectional anti-entropy over a SyncTransport.
 */
export class WeaveDoc {
  readonly nodeId: NodeId;
  readonly room: string;
  readonly root: CRDTMap;

  /** Author of the characters typed here. Unique to this session, as it may start without its earlier data. */
  private readonly textSite: string;
  private clock: HLC;
  private readonly now: () => number;
  private transport: SyncTransport | undefined;
  private unsubscribeTransport: (() => void) | undefined;
  private readonly listeners = new Set<DocListener>();
  private batchDepth = 0;
  private batchedPatch: CRDTMapState | undefined;

  constructor(options: WeaveDocOptions) {
    this.nodeId = options.nodeId;
    this.room = options.room;
    this.now = options.now ?? (() => Date.now());
    this.clock = createHLC(this.nodeId, this.now());
    this.textSite = `${this.nodeId}.${this.clock.ts.toString(36)}`;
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

  /**
   * Groups every local write made by `fn` into one delta and one notification, so that peers never see
   * an intermediate state. Batches can be nested. This is not a transaction: if `fn` throws, the writes
   * made before the error are kept and sent.
   */
  batch<T>(fn: () => T): T {
    this.batchDepth++;
    try {
      return fn();
    } finally {
      this.batchDepth--;
      const patch = this.batchedPatch;
      if (this.batchDepth === 0 && patch) {
        this.batchedPatch = undefined;
        this.emitLocalDelta(patch, this.getClock());
      }
    }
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

  /**
   * Moves a root PN-Counter to `target` by emitting the difference with its current local value.
   * Concurrent increments from other peers are preserved and applied on top.
   */
  setCounter(field: string, target: number): boolean {
    const node = this.root.get(field);
    if (!(node instanceof PNCounter)) {
      throw new Error(`Field '${field}' is not a PNCounter (kind='${node.kind}')`);
    }
    if (!Number.isFinite(target)) {
      throw new Error(`Cannot assign a non-numeric value to counter '${field}'.`);
    }
    return this.add(field, target - node.value());
  }

  /** Writes an LWW field nested inside a root CRDTMap (e.g. `settings.theme = "dark"`). */
  mapSetField(field: string, key: string, value: unknown): boolean {
    const map = this.getMap(field);
    const hlc = this.tick();
    const delta = map.setField(key, value, hlc);
    if (!delta) return false;
    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: delta } }, hlc);
    return true;
  }

  /** Increments or decrements a PN-Counter field nested inside a root CRDTMap. */
  mapAddField(field: string, key: string, amount: number): boolean {
    const map = this.getMap(field);
    const hlc = this.tick();
    const delta = map.addField(key, amount, this.nodeId);
    if (!delta) return false;
    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: delta } }, hlc);
    return true;
  }

  /** Writes every field present in `values` into a root CRDTMap; omitted fields are left untouched. */
  mapAssign(field: string, values: Record<string, unknown>): boolean {
    const map = this.getMap(field);
    const unknownKey = Object.keys(values).find((key) => !map.has(key));
    if (unknownKey !== undefined) {
      throw new Error(`Unknown CRDTMap field: '${field}.${unknownKey}'`);
    }
    const hlc = this.tick();
    const delta = map.applyInitialObject(values, hlc, this.nodeId);
    if (Object.keys(delta.fields).length === 0) return false;
    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: delta } }, hlc);
    return true;
  }

  /**
   * Edits a root text: removes the characters `remove`, then types `insert` after the character `after`
   * (`null` for the start). Identities come from `getText(field).ids()`. Returns those of the new characters.
   */
  textEdit(field: string, after: string | null, remove: readonly string[], insert: string): string[] {
    return this.emitTextEdit(field, this.getText(field).edit(after, remove, insert, this.textSite));
  }

  /** Removes `deleteCount` characters of a root text at `index`, then types `insert` there. */
  textSplice(field: string, index: number, deleteCount: number, insert: string): string[] {
    return this.emitTextEdit(field, this.getText(field).splice(index, deleteCount, insert, this.textSite));
  }

  /** Turns a root text into `value`, changing only the part that differs. Returns false if nothing does. */
  textReplace(field: string, value: string): boolean {
    const { index, removed, inserted } = diffText(this.getText(field).value(), value);
    if (removed === 0 && inserted === "") return false;
    this.textSplice(field, index, removed, inserted);
    return true;
  }

  private emitTextEdit(field: string, edit: TextEdit | null): string[] {
    if (!edit) return [];
    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: edit.delta } }, this.tick());
    return edit.ids;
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

  /**
   * Moves an item of a root ORList so that it ends up at `index` (clamped to the list bounds).
   * Returns false if it is already there or no longer exists.
   */
  listMove(field: string, itemId: string, index: number): boolean {
    const list = this.getList(field);
    if (typeof index !== "number" || Number.isNaN(index)) {
      throw new Error(`Cannot move an item of list '${field}': the index is not a number.`);
    }
    const hlc = this.tick();
    const delta = list.move(itemId, index, hlc);
    if (!delta) return false;
    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: delta } }, hlc);
    return true;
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

  /**
   * Replaces the visible content of a root ORList in a single delta: items absent from `next` are
   * removed and new values are inserted in place. Items pushed concurrently by other peers survive.
   * Kept items must stay in their current relative order (moving items is not supported).
   */
  listReplace(field: string, next: ListReplaceEntry[]): boolean {
    const list = this.getList(field);
    const currentIds = list.items().map((item) => item.id);
    const position = new Map(currentIds.map((id, index) => [id, index]));
    const kept = new Set<string>();

    // Validate everything before mutating so a rejected call leaves the list untouched
    let lastPosition = -1;
    for (const entry of next) {
      if (!("keepId" in entry)) continue;
      const pos = position.get(entry.keepId);
      if (pos === undefined) {
        throw new Error(`Cannot keep item '${entry.keepId}': it is not in list '${field}'.`);
      }
      if (pos <= lastPosition) {
        throw new Error(`Cannot reorder or duplicate existing items of shared list '${field}'.`);
      }
      lastPosition = pos;
      kept.add(entry.keepId);
    }

    const entries: ORListState["entries"] = {};
    for (const id of currentIds) {
      if (kept.has(id)) continue;
      Object.assign(entries, list.remove(id, this.tick())?.entries);
    }
    next.forEach((entry, index) => {
      if ("keepId" in entry) return;
      // Each insertion needs its own clock tick because item IDs derive from it
      Object.assign(entries, list.insert(index, entry.value, this.tick()).delta.entries);
    });

    if (Object.keys(entries).length === 0) return false;
    this.emitLocalDelta(
      { kind: "crdt-map", fields: { [field]: { kind: "or-list", entries } } },
      this.getClock()
    );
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

  /**
   * Merges a remote state snapshot or delta directly into the document.
   * Also moves the local clock past every merged timestamp: a snapshot restored from storage may
   * hold writes from a peer whose clock runs ahead, and later local writes must still win over them.
   */
  mergeState(remote: CRDTMapState): boolean {
    const remoteClock = maxStateHLC(remote);
    if (compareHLC(remoteClock, this.clock) > 0) {
      this.clock = receiveHLC(this.clock, remoteClock, this.now());
    }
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

  getText(field: string): RGAText {
    const node = this.root.get(field);
    if (!(node instanceof RGAText)) {
      throw new Error(`Field '${field}' is not a text (kind='${node.kind}')`);
    }
    return node;
  }

  private getMap(field: string): CRDTMap {
    const node = this.root.get(field);
    if (!(node instanceof CRDTMap)) {
      throw new Error(`Field '${field}' is not a CRDTMap (kind='${node.kind}')`);
    }
    return node;
  }

  private tick(): HLC {
    this.clock = tickHLC(this.clock, this.now());
    return { ...this.clock };
  }

  private emitLocalDelta(patch: CRDTMapState, hlc: HLC): void {
    if (this.batchDepth > 0) {
      this.batchedPatch = this.batchedPatch ? joinStates(this.batchedPatch, patch) : patch;
      return;
    }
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
