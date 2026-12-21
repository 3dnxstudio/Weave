import type { AppSchema, NodeId, PeerState, SyncTransport, TextPath, WeaveDoc } from "@weave/crdt";
import type { UserIdentity } from "./identity.js";
import type { StateStorage } from "./storage.js";

export interface CreateAppOptions {
  name: string;
  room: string;
  nodeId?: NodeId;
  userName?: string;
  /** Who uses the app, if it must be the same the next time (see `browserIdentity`). Replaces `userName`. */
  identity?: UserIdentity;
  userColor?: string;
  schema: AppSchema;
  transport?: SyncTransport;
  /** Images that the program can show: their name, then their content (`data:image/...`). */
  images?: Readonly<Record<string, string>>;
  /** Optional local state persistence adapter (e.g. IndexedDBStorage or MemoryStorage). */
  storage?: StateStorage;
  /** Time in ms between two snapshots written to storage while changes keep coming (default: 150 ms). */
  storageIntervalMs?: number;
  /** Throttle interval for the presence channel (default 33 ms ≈ 30 Hz). */
  presenceThrottleMs?: number;
  /** Injectable physical clock for deterministic tests. */
  now?: () => number;
  /** Time left to each peer to answer a newcomer, before the next one does (default: 300 ms). */
  syncTurnMs?: number;
  /** Time left to find out who is already there before being the host (default: 1 s). */
  hostDelayMs?: number;
}

export interface NetworkStatus {
  online: boolean;
  latencyMs: number;
  pendingOps: number;
  /** Someone in the room has another version of the program open, with other shared variables or fields. */
  otherVersion: boolean;
}

export interface LocalIdentity {
  /** Identity of this page, different each time it is loaded. */
  readonly id: NodeId;
  /** Identity of the person, the same from one page to the next. It cannot be proved. */
  readonly user: string;
  readonly name: string;
  readonly color: string;
  readonly online: boolean;
  /** True for one peer of the room at a time, which can then decide for the others, such as in a game. */
  readonly isHost: boolean;
}

/** Keys held down, for `keys`. `x` and `y` are the direction they give, between -1 and 1. */
export interface Keys {
  readonly up: boolean;
  readonly down: boolean;
  readonly left: boolean;
  readonly right: boolean;
  readonly space: boolean;
  readonly x: number;
  readonly y: number;
}

export interface SharedListItem {
  readonly $id: string;
  [key: string]: unknown;
}

/** A remote peer. Its `presence` variables can also be read directly, as in `p.cursor`. */
export type Peer = PeerState & Record<string, unknown>;
export type PeersList = Peer[] & { readonly count: number };

export interface WeaveAppInstance {
  readonly name: string;
  readonly room: string;
  readonly nodeId: NodeId;
  readonly me: LocalIdentity;
  readonly doc: WeaveDoc;
  /** Address of an image of the program, `undefined` if it has none of this name. */
  imageOf(name: unknown): string | undefined;
  readonly peers: PeersList;
  readonly network: NetworkStatus;
  /** Resolves once initial storage hydration (if configured) completes. */
  readonly ready: Promise<void>;
  /** Line of the program that is creating a part of the view: its errors will say it. */
  line?: number;
  /** Number of currently active reactive effects (useful for leak verification). */
  readonly effectCount: number;

  getShared(key: string): unknown;
  /**
   * Assigns a whole shared variable, whatever its CRDT: overwrites an LWW-Register, moves a
   * PN-Counter by the difference, changes the part of a text that differs, writes the given CRDT-Map fields, or replaces an OR-List content.
   */
  setShared(key: string, value: unknown): void;
  addShared(key: string, amount: number): void;
  /**
   * Edits a text declared with `@text`, a variable or a field: removes the characters `remove` and types
   * `insert` after `after`. `onEdited` receives the identities of the new characters, before the view is refreshed.
   */
  editText(
    at: TextPath,
    after: string | null,
    remove: readonly string[],
    insert: string,
    onEdited?: (added: string[]) => void
  ): void;
  setSharedField(key: string, field: string, value: unknown): void;
  addSharedField(key: string, field: string, amount: number): void;
  /** Items of a shared list. Those that are not objects, such as texts, are given as they are, without `$id`. */
  getSharedList(key: string): SharedListItem[];
  /** Identities of the items of a shared list, in the same order. */
  getSharedIds(key: string): string[];
  /** Identity of an item given by itself or by its identity: for a simple value, the first equal one. Empty if there is none. */
  itemId(key: string, itemOrId: unknown): string;
  pushShared(key: string, item: unknown): string;
  insertShared(key: string, index: number, item: unknown): string;
  /** Moves an item so that it ends up at `index`, keeping concurrent edits of its fields. */
  moveShared(key: string, itemOrId: unknown, index: number): void;
  removeShared(key: string, itemOrId: unknown): void;
  setItemField(listKey: string, itemId: string, field: string, value: unknown): void;
  addItemField(listKey: string, itemId: string, field: string, amount: number): void;

  getLocal(key: string): unknown;
  setLocal(key: string, value: unknown): void;

  /** Changes `me.name`, here and for the others. */
  setName(name: string): void;

  getPresence(key: string): unknown;
  setPresence(key: string, value: unknown): void;
  getPeers(): PeersList;

  /** Keys held down. Only followed if the program reads `keys`. */
  readonly keys: Keys;
  setKeys(keys: Keys): void;

  /** Runs `fn`, then sends all its shared writes as one delta and refreshes the view once. */
  batch(fn: () => void): void;
  /**
   * Takes back the last step made here that still has an effect. Never what others did: see `UndoManager` in
   * `@weave/crdt`. Returns false if there is nothing to undo.
   */
  undo(): boolean;
  /** Makes again the last step undone. Returns false if there is none, or if something was written since. */
  redo(): boolean;
  /** Runs `fn`, whose shared writes are undone together. They still reach the other peers one by one. */
  asOneStep(fn: () => void, gesture?: object): void;
  setOnline(online: boolean): void;
  requestSync(): void;
  flushStorage(): Promise<void>;
  effect(fn: () => void): () => void;
  /** Runs `fn` collecting all effects created inside and returns a single disposer. */
  createScope(fn: () => void): () => void;
  /** Registers a cleanup run with the current scope, for what lives outside of its DOM nodes. */
  onDispose(fn: () => void): void;
  destroy(): void;
}
