import { CRDTMap } from "./crdt-map.js";
import { createNodeFromSchema } from "./factory.js";
import { compareHLC, createHLC, maxStateHLC, receiveHLC, tickHLC } from "./hlc.js";
import { joinStates } from "./join.js";
import { LWWRegister } from "./lww.js";
import { ORList } from "./or-list.js";
import { PNCounter } from "./pn-counter.js";
import { diffText, RGAText, type TextEdit } from "./rga-text.js";
import type {
  CRDTFieldSchema,
  CRDTMapState,
  CRDTNode,
  HLC,
  NodeId,
  ORListState,
  SyncTransport,
  WireMessage
} from "./types.js";
import { Synchronizer, type SyncTurns } from "./sync.js";
import type { ChangeRecorder, FieldPath, Version } from "./undo.js";
import { cleanState, isHLC } from "./validate.js";

export interface WeaveDocOptions {
  nodeId: NodeId;
  room: string;
  schema: Record<string, CRDTFieldSchema>;
  transport?: SyncTransport;
  /** Injectable physical clock (useful for simulating clock skew in tests). */
  now?: () => number;
  /**
   * Makes peers answer someone who joins one after the other, and only if something is still missing. Otherwise they
   * all answer at once, which does no harm, but each answer can be as large as the document.
   */
  syncTurns?: SyncTurns;
}

/** One slot of the target content passed to `WeaveDoc.listReplace()`. */
export type ListReplaceEntry = { keepId: string } | { value: unknown };

/** Where a text is. A variable can be given by its name alone. */
export type TextPath = string | FieldPath;

export type DocListener = (source: "local" | "remote") => void;

/**
 * Shared Weave document: coordinates the root CRDTMap, Hybrid Logical Clock,
 * minimal delta emission, and 1-RTT bidirectional anti-entropy over a SyncTransport.
 */
export class WeaveDoc {
  readonly nodeId: NodeId;
  readonly room: string;
  readonly root: CRDTMap;

  /**
   * Author of the characters typed here. Unique to this session, as it may start without its earlier data.
   * Ends with the time of its start (see `RGAText.lastSession`).
   */
  private readonly textSite: string;
  private clock: HLC;
  private readonly now: () => number;
  private transport: SyncTransport | undefined;
  private unsubscribeTransport: (() => void) | undefined;
  private readonly listeners = new Set<DocListener>();
  private changes = 0;
  private batchDepth = 0;
  private batchedPatches: CRDTMapState[] = [];
  private recorder: ChangeRecorder | undefined;
  private readonly sync: Synchronizer;

  constructor(options: WeaveDocOptions) {
    this.nodeId = options.nodeId;
    this.room = options.room;
    this.now = options.now ?? (() => Date.now());
    this.clock = createHLC(this.nodeId, this.now());
    this.textSite = `${this.nodeId}.${this.clock.ts.toString(36)}`;
    this.root = new CRDTMap(options.schema, createNodeFromSchema);
    const doc = this;
    this.sync = new Synchronizer(
      {
        nodeId: this.nodeId,
        get revision() {
          return doc.changes;
        },
        state: () => this.state(),
        merge: (state) => void this.mergeState(state),
        share: (patch) => this.transport?.send({ type: "DELTA", room: this.room, from: this.nodeId, hlc: this.tick(), patch }),
        send: (message) => this.transport?.send({ ...message, room: this.room, from: this.nodeId, hlc: this.tick() }),
        now: this.now
      },
      options.syncTurns
    );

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
    this.sync.stop();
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

  /** Tells `recorder` about every write made here from now on (see `UndoManager`). */
  attachRecorder(recorder: ChangeRecorder): void {
    this.recorder = recorder;
  }

  /** Different after each change, even in the middle of a batch: what was read before may be out of date. */
  get revision(): number {
    return this.changes;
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

  /** Compares this document with the ones of the others, and exchanges what differs (e.g. when coming back online). */
  requestSync(): void {
    if (this.transport) this.sync.request();
  }

  /**
   * Groups every local write made by `fn` into one delta and one notification, so that peers never see
   * an intermediate state. Batches can be nested. This is not a transaction: if `fn` throws, the writes
   * made before the error are kept and sent.
   */
  batch<T>(fn: () => T): T {
    this.batchDepth++;
    this.recorder?.begin();
    try {
      return fn();
    } finally {
      this.recorder?.end();
      this.batchDepth--;
      const patches = this.batchedPatches;
      if (this.batchDepth === 0 && patches.length > 0) {
        this.batchedPatches = [];
        this.emitLocalDelta(joinAll(patches), this.getClock());
      }
    }
  }

  /** Writes a root LWW field. */
  set(field: string, value: unknown): boolean {
    return this.setField([field], value);
  }

  /** Increments or decrements a root PN-Counter field. */
  add(field: string, amount: number): boolean {
    return this.addToField([field], amount);
  }

  /**
   * Writes an LWW field, or changes the part of a text that differs, wherever it is. Returns false if its item
   * does not exist.
   */
  setField(path: FieldPath, value: unknown): boolean {
    if (this.mapOf(path)?.get(path.at(-1)!) instanceof RGAText) return this.textReplace(path, String(value ?? ""));
    return this.changeField(path, (map, key, hlc) => map.setField(key, value, hlc));
  }

  /** Increments or decrements a PN-Counter, wherever it is. Returns false if its item does not exist. */
  addToField(path: FieldPath, amount: number): boolean {
    return this.changeField(path, (map, key) => map.addField(key, amount, this.nodeId));
  }

  /** Value of an LWW field and time of its last write. */
  fieldVersion(path: FieldPath): Version | null {
    const node = this.mapOf(path)?.get(path.at(-1)!);
    return node instanceof LWWRegister ? { value: node.value(), clock: node.clock() } : null;
  }

  private mapOf(path: FieldPath): CRDTMap | null {
    if (path.length === 1) return this.root;
    const map = path.length === 2 ? this.getMap(path[0]) : this.getList(path[0]).getEntryNode(path[1]);
    return map instanceof CRDTMap ? map : null;
  }

  private changeField(
    path: FieldPath,
    change: (map: CRDTMap, key: string, hlc: HLC) => CRDTMapState | null
  ): boolean {
    const map = this.mapOf(path);
    if (!map) return false;
    const key = path.at(-1)!;
    const node = map.get(key);
    const hlc = this.tickAfter(node instanceof LWWRegister ? node.lastWrite() : undefined);
    const before = read(node);
    const delta = change(map, key, hlc);
    if (!delta) return false;

    const after = read(node);
    if (typeof before === "number" && typeof after === "number") {
      if (after !== before) this.recorder?.record({ kind: "add", path, amount: after - before });
    } else if (before && after) {
      this.recorder?.record({ kind: "set", path, before: before as Version, after: after as Version });
    }

    this.emitFieldDelta(path, delta, hlc);
    return true;
  }

  /** Sends the delta of the object that holds a field. */
  private emitFieldDelta(path: FieldPath, delta: CRDTMapState, hlc: HLC): void {
    const [field] = path;
    const inner = path.length === 3 ? this.getList(field).wrapItemDelta(path[1], delta)! : delta;
    this.emitLocalDelta(path.length === 1 ? delta : { kind: "crdt-map", fields: { [field]: inner } }, hlc);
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
    return this.setField([field, key], value);
  }

  /** Increments or decrements a PN-Counter field nested inside a root CRDTMap. */
  mapAddField(field: string, key: string, amount: number): boolean {
    return this.addToField([field, key], amount);
  }

  /** Writes every field present in `values` into a root CRDTMap; omitted fields are left untouched. */
  mapAssign(field: string, values: Record<string, unknown>): boolean {
    const map = this.getMap(field);
    const unknownKey = Object.keys(values).find((key) => !map.has(key));
    if (unknownKey !== undefined) {
      throw new Error(`Unknown CRDTMap field: '${field}.${unknownKey}'`);
    }
    return this.batch(() => {
      let changed = false;
      for (const [key, value] of Object.entries(values)) {
        const assign = (target: CRDTMap, _: string, hlc: HLC): CRDTMapState | null => {
          const delta = target.applyInitialObject({ [key]: value }, hlc, this.nodeId);
          return Object.hasOwn(delta.fields, key) ? delta : null;
        };
        const isText = map.get(key) instanceof RGAText;
        if (isText ? this.setField([field, key], value) : this.changeField([field, key], assign)) changed = true;
      }
      return changed;
    });
  }

  /**
   * Edits a text: removes the characters `remove`, then types `insert` after the character `after` (`null` for
   * the start). Identities come from `getText(at).ids()`. Returns those of the new characters.
   */
  textEdit(at: TextPath, after: string | null, remove: readonly string[], insert: string): string[] {
    return this.changeText(at, (text) => text.edit(after, remove, insert, this.textSite));
  }

  /** Removes `deleteCount` characters of a text at `index`, then types `insert` there. */
  textSplice(at: TextPath, index: number, deleteCount: number, insert: string): string[] {
    return this.changeText(at, (text) => text.splice(index, deleteCount, insert, this.textSite));
  }

  /** Turns a text into `value`, changing only the part that differs. Returns false if nothing does. */
  textReplace(at: TextPath, value: string): boolean {
    const text = this.getText(at);
    if (!text) return false;
    const { index, removed, inserted } = diffText(text.value(), value);
    if (removed === 0 && inserted === "") return false;
    this.textSplice(at, index, removed, inserted);
    return true;
  }

  /** Types deleted characters again where they were (see `RGAText.retype`). Returns the new identities. */
  textRetype(at: TextPath, deleted: readonly string[], text: string): string[] {
    return this.changeText(at, (node) => node.retype(deleted, text, this.textSite));
  }

  private changeText(at: TextPath, change: (text: RGAText) => TextEdit | null): string[] {
    const path = pathOf(at);
    const text = this.getText(path);
    const edit = text && change(text);
    if (!edit) return [];
    this.recorder?.record({ kind: "text", path, inserted: edit.ids, removed: edit.removed });
    this.emitFieldDelta(path, { kind: "crdt-map", fields: { [path.at(-1)!]: edit.delta } }, this.tick());
    return edit.ids;
  }

  /** Appends an item to a root ORList and returns its stable ID. */
  listPush<T>(field: string, item: T): string {
    const list = this.getList<T>(field);
    const hlc = this.tick();
    const { id, delta } = list.push(item, hlc);
    this.recorder?.record({ kind: "insert", list: field, id });
    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: delta } }, hlc);
    return id;
  }

  /** Inserts an item at the specified index of a root ORList. */
  listInsert<T>(field: string, index: number, item: T): string {
    const list = this.getList<T>(field);
    const hlc = this.tick();
    const { id, delta } = list.insert(index, item, hlc);
    this.recorder?.record({ kind: "insert", list: field, id });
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
    return this.changePosition(field, itemId, (hlc) => list.move(itemId, index, hlc));
  }

  /** Order key of an item and time of its last move, or `null` if it is deleted. */
  listPosition(field: string, itemId: string): Version<string> | null {
    return this.getList(field).position(itemId);
  }

  /** Puts an item back at an order key it had before. */
  listSetPosition(field: string, itemId: string, orderKey: string): boolean {
    return this.changePosition(field, itemId, (hlc) => this.getList(field).setPosition(itemId, orderKey, hlc));
  }

  private changePosition(field: string, id: string, change: (hlc: HLC) => ORListState | null): boolean {
    const before = this.listPosition(field, id);
    const hlc = this.tickAfter(this.getList(field).lastDecision(id));
    const delta = change(hlc);
    if (!before || !delta) return false;
    this.recorder?.record({ kind: "move", list: field, id, before, after: this.listPosition(field, id)! });
    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: delta } }, hlc);
    return true;
  }

  /** Removes an item from a root ORList by its `itemId`. */
  listRemove(field: string, itemId: string): boolean {
    const list = this.getList(field);
    const hlc = this.tickAfter(list.lastDecision(itemId));
    const delta = list.remove(itemId, hlc);
    if (!delta) return false;
    this.recorder?.record({ kind: "remove", list: field, id: itemId, at: hlc });
    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: delta } }, hlc);
    return true;
  }

  /** Undoes the deletion of an item made at `deletion`. Returns false if someone has deleted it again since. */
  listRestore(field: string, itemId: string, deletion: HLC): boolean {
    const delta = this.getList(field).restore(itemId, deletion);
    if (!delta) return false;
    this.recorder?.record({ kind: "insert", list: field, id: itemId });
    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: delta } }, this.tick());
    return true;
  }

  /** Forgets the items deleted long ago from every root list (see `ORList.compactTombstones`). */
  compactTombstones(olderThanMs: number): number {
    return this.compactLists((list) => list.compactTombstones(olderThanMs, this.now()));
  }

  /** Drops the content of the items deleted long ago from every root list (see `ORList.dropDeletedContent`). */
  dropDeletedContent(olderThanMs: number): number {
    return this.compactLists((list) => list.dropDeletedContent(olderThanMs, this.now(), this.nodeId));
  }

  private compactLists(compact: (list: ORList) => number): number {
    let count = 0;
    for (const field of this.root.keys()) {
      const node = this.root.get(field);
      if (node instanceof ORList) count += compact(node);
    }
    if (count > 0) this.changes++;
    return count;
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
    return this.batch(() => {
      for (const id of currentIds) {
        if (kept.has(id)) continue;
        const at = this.tickAfter(list.lastDecision(id));
        Object.assign(entries, list.remove(id, at)?.entries);
        this.recorder?.record({ kind: "remove", list: field, id, at });
      }
      next.forEach((entry, index) => {
        if ("keepId" in entry) return;
        // Each insertion needs its own clock tick because item IDs derive from it
        const { id, delta } = list.insert(index, entry.value, this.tick());
        Object.assign(entries, delta.entries);
        this.recorder?.record({ kind: "insert", list: field, id });
      });

      if (Object.keys(entries).length === 0) return false;
      this.emitLocalDelta(
        { kind: "crdt-map", fields: { [field]: { kind: "or-list", entries } } },
        this.getClock()
      );
      return true;
    });
  }

  /** Updates an LWW field on an object item inside a root ORList. */
  listSetItemField(field: string, itemId: string, itemField: string, value: unknown): boolean {
    return this.setField([field, itemId, itemField], value);
  }

  /** Increments or decrements a PN-Counter field on an object item inside a root ORList. */
  listAddItemField(field: string, itemId: string, itemField: string, amount: number): boolean {
    return this.addToField([field, itemId, itemField], amount);
  }

  /**
   * Merges a remote state snapshot or delta directly into the document, without the parts that are not valid.
   * Also moves the local clock past the merged timestamps, unless they are far ahead.
   */
  mergeState(state: CRDTMapState): boolean {
    const remote = cleanState(state);
    if (remote?.kind !== "crdt-map") return false;
    const remoteClock = maxStateHLC(remote);
    if (compareHLC(remoteClock, this.clock) > 0) {
      this.clock = receiveHLC(this.clock, remoteClock, this.now());
    }
    const changed = this.root.merge(remote);
    if (changed) {
      this.changes++;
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

  /** Text of a variable, or of a field: `null` if its item does not exist. */
  getText(field: string): RGAText;
  getText(at: TextPath): RGAText | null;
  getText(at: TextPath): RGAText | null {
    const path = pathOf(at);
    const node = this.mapOf(path)?.get(path.at(-1)!);
    if (node && !(node instanceof RGAText)) {
      throw new Error(`Field '${path.join(".")}' is not a text (kind='${node.kind}')`);
    }
    return node ?? null;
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

  /**
   * Time of a write that replaces another one. Always later, even if the other one comes from a clock that is
   * years ahead: it could not be changed otherwise.
   */
  private tickAfter(previous: HLC | undefined): HLC {
    const hlc = this.tick();
    if (!previous || compareHLC(hlc, previous) > 0) return hlc;
    return { ts: previous.ts, count: previous.count + 1, node: this.nodeId };
  }

  private emitLocalDelta(patch: CRDTMapState, hlc: HLC): void {
    this.changes++;
    if (this.batchDepth > 0) {
      this.batchedPatches.push(patch);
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
    this.sync.see(message);
    if (!("hlc" in message) || !isHLC(message.hlc)) return;

    this.clock = receiveHLC(this.clock, message.hlc, this.now());
    if (message.type === "DELTA") this.mergeState(message.patch);
    else this.sync.receive(message);
  }

  private notify(source: "local" | "remote"): void {
    for (const listener of this.listeners) {
      listener(source);
    }
  }
}

/** Joins patches in order. Neighbors first, so that a large batch does not copy its whole content each time. */
function joinAll(patches: CRDTMapState[]): CRDTMapState {
  while (patches.length > 1) {
    const joined: CRDTMapState[] = [];
    for (let i = 0; i < patches.length; i += 2) {
      const next = patches[i + 1];
      joined.push(next ? joinStates(patches[i]!, next) : patches[i]!);
    }
    patches = joined;
  }
  return patches[0]!;
}

const pathOf = (at: TextPath): FieldPath => (typeof at === "string" ? [at] : at);

/** Amount of a counter, or version of a register. */
function read(node: CRDTNode): number | Version | null {
  if (node instanceof PNCounter) return node.value();
  return node instanceof LWWRegister ? { value: node.value(), clock: node.clock() } : null;
}
