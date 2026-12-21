import { KEEP_DELETED_MS, UndoManager, WeaveDoc, type ListReplaceEntry, type TextPath } from "@weave/crdt";
import { reportError } from "./errors.js";
import { temporaryIdentity } from "./identity.js";
import { keysFrom } from "./game.js";
import { PresenceManager } from "./presence.js";
import type {
  CreateAppOptions,
  NetworkStatus,
  Peer,
  PeersList,
  SharedListItem,
  WeaveAppInstance
} from "./types.js";

/** Short name of the shared state that a program declares. What it shows can change without changing it. */
function versionOf(schema: unknown): string {
  const text = JSON.stringify(schema, (key, value: unknown) => (key === "initial" ? undefined : value));
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36);
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Someone who comes back after a longer absence brings back the items that the others have deleted meanwhile. */
const REMEMBER_DELETED_MS = 90 * DAY_MS;

const PALETTE = ["#6366f1", "#ec4899", "#10b981", "#f59e0b", "#06b6d4", "#8b5cf6"];

function pickColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length]!;
}

/** Maps an assigned array to list slots: items read from this list are kept, anything else is new. */
function toListEntries(value: unknown, current: readonly { id: string; value: unknown }[]): ListReplaceEntry[] {
  if (!Array.isArray(value)) {
    throw new Error("A shared list can only be assigned another list.");
  }
  const currentIds = new Set(current.map((item) => item.id));
  let next = 0;
  return value.map((item: unknown) => {
    if (hasIdentity(item)) {
      const { $id, ...fields } = item;
      return currentIds.has($id) ? { keepId: $id } : { value: fields };
    }
    // A simple value has no identity: takes the first equal one after those already kept
    const at = current.findIndex((each, i) => i >= next && Object.is(each.value, item));
    if (at === -1) return { value: item };
    next = at + 1;
    return { keepId: current[at]!.id };
  });
}

const hasIdentity = (item: unknown): item is SharedListItem => typeof item === "object" && item !== null && "$id" in item;

/** Creates a complete Weave application instance (CRDT + local + presence + persistence + reactivity). */
export function createApp(options: CreateAppOptions): WeaveAppInstance {
  const nodeId = options.nodeId ?? `peer-${Math.random().toString(36).slice(2, 8)}`;
  const identity = options.identity ?? temporaryIdentity(nodeId, options.userName ?? nodeId);
  const userColor = options.userColor ?? pickColor(identity.user);
  const storageKey = `weave:${options.name}:${options.room}`;
  const storageIntervalMs = options.storageIntervalMs ?? 150;

  const localState: Record<string, unknown> = { ...options.schema.local };
  const effects = new Set<() => void>();
  const network: NetworkStatus = { online: true, latencyMs: 0, pendingOps: 0, otherVersion: false };

  /** What is created outside of any other scope, and lasts as long as the app. */
  const rootScope = new Set<() => void>();
  let activeScope: Set<() => void> | null = null;
  let notifyScheduled = false;
  let keys = keysFrom(new Set());
  /** Effects being run, and what they have read that changes too often to refresh the view for nothing. */
  let effectDepth = 0;
  const watched = { presence: false, keys: false };
  let isSettled = !options.transport;
  let batchDepth = 0;
  let notifyAfterBatch = false;
  let destroyed = false;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingSave = false;
  /** False until what was stored is loaded: saving before would put an incomplete copy in its place. */
  let canSave = false;
  let nextSaveAt = 0;

  const runEffect = (fn: () => void): void => {
    effectDepth++;
    try {
      fn();
    } finally {
      effectDepth--;
    }
  };

  /** What each effect that fails has reported, so that it does not say it again at each change. */
  const failures = new WeakMap<() => void, string>();
  const lines = new WeakMap<() => void, number>();

  /** One wrong expression must not freeze everything that comes after it in the view. */
  const tryEffect = (fn: () => void): void => {
    try {
      runEffect(fn);
      failures.delete(fn);
    } catch (error) {
      if (failures.get(fn) === String(error)) return;
      failures.set(fn, String(error));
      reportError(error, lines.get(fn));
    }
  };

  const notifyAll = (): void => {
    if (batchDepth > 0) {
      notifyAfterBatch = true;
      return;
    }
    if (notifyScheduled || destroyed) return;
    notifyScheduled = true;
    try {
      // Snapshot array in case an effect dynamically adds/disposes sibling effects
      for (const fn of Array.from(effects)) {
        if (effects.has(fn)) tryEffect(fn);
      }
    } finally {
      notifyScheduled = false;
    }
  };

  const doc = new WeaveDoc({
    nodeId,
    room: options.room,
    schema: options.schema.shared,
    transport: options.transport,
    now: options.now,
    syncTurns: {
      ms: options.syncTurnMs ?? 300,
      later: (run, ms) => {
        const timer = setTimeout(run, ms);
        (timer as unknown as { unref?: () => void }).unref?.();
        return () => clearTimeout(timer);
      }
    }
  });
  const history = new UndoManager(doc, { now: options.now });

  const flushStorage = async (): Promise<void> => {
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
    if (!options.storage || !canSave) return;
    pendingSave = false;
    const startedAt = performance.now();
    const saved = options.storage.save(storageKey, doc.state());
    // A large room takes longer to copy: leaves it at most a tenth of the time
    const now = performance.now();
    nextSaveAt = now + Math.max(storageIntervalMs, (now - startedAt) * 10);
    await saved;
  };

  /**
   * Saves at once, then at regular intervals while changes keep coming. Waiting for them to stop would save
   * nothing during a drag or a game, and would lose the last change of a page that is closed.
   */
  const scheduleSave = (): void => {
    if (!options.storage || destroyed) return;
    pendingSave = true;
    if (!canSave || saveTimer !== undefined) return;
    const wait = nextSaveAt - performance.now();
    if (storageIntervalMs <= 0 || wait <= 0) {
      void flushStorage();
      return;
    }
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      void flushStorage();
    }, wait);
    const maybeNodeTimer = saveTimer as unknown as { unref?: () => void };
    maybeNodeTimer?.unref?.();
  };

  doc.subscribe(() => {
    if (!network.online) {
      network.pendingOps += 1;
    }
    scheduleSave();
    notifyAll();
  });

  /** Replaced below: the first messages can come while the presence is being created. */
  let presenceChanged = notifyAll;
  const presence = new PresenceManager({
    room: options.room,
    nodeId,
    user: identity.user,
    name: identity.name,
    color: userColor,
    palette: options.userColor ? undefined : PALETTE,
    initial: options.schema.presence,
    version: versionOf(options.schema.shared),
    transport: options.transport,
    throttleMs: options.presenceThrottleMs,
    now: options.now,
    onChange: () => presenceChanged()
  });
  const checkVersions = (): void => {
    const hadOtherVersion = network.otherVersion;
    network.otherVersion = presence.hasOtherVersion();
    if (network.otherVersion && !hadOtherVersion) {
      console.warn("Someone in this room has another version of this app open. Reload the page to get the latest one.");
    }
  };
  presenceChanged = () => {
    checkVersions();
    notifyAll();
  };
  checkVersions();

  const nameChanged = (): void => {
    presence.setName(identity.name);
    notifyAll();
  };
  const stopRenames = identity.onRename?.(nameChanged);
  if (stopRenames) rootScope.add(stopRenames);

  // Subscribe to transport connectivity changes when supported (e.g. WebSocketRelayTransport)
  const unsubscribeStatus = options.transport?.onStatusChange?.((online) => {
    if (destroyed) return;
    network.online = online;
    if (online) network.pendingOps = 0;
    // Even offline: the other tabs of this browser can still be reached
    doc.requestSync();
    presence.broadcast(true);
    notifyAll();
  });

  /** Makes room: without it, a room that lives long would keep everything that was ever deleted. */
  const tidy = (): void => {
    if (doc.compactTombstones(REMEMBER_DELETED_MS) + doc.dropDeletedContent(KEEP_DELETED_MS) > 0) scheduleSave();
  };
  const tidying = setInterval(tidy, DAY_MS / 24);
  (tidying as unknown as { unref?: () => void }).unref?.();
  rootScope.add(() => clearInterval(tidying));

  // Async hydration from local persistence (commutative CRDT merge)
  const ready: Promise<void> = options.storage
    ? options.storage
        .load(storageKey)
        .catch(() => null) // Storage read errors should never block app boot
        .then((saved) => {
          if (destroyed) return;
          if (saved) doc.mergeState(saved);
          canSave = true;
          tidy();
          if (pendingSave) scheduleSave();
          if (saved && network.online) doc.requestSync();
        })
    : Promise.resolve();

  const makePeersList = (): PeersList => {
    const arr = presence.getPeers().map(
      // A program may have a presence variable named `user`: it comes first
      ({ id, user, name, color, presence: values, lastSeen }): Peer => ({ lastSeen, user, ...values, id, name, color, presence: values })
    ) as Peer[] & { count: number };
    Object.defineProperty(arr, "count", {
      value: arr.length,
      enumerable: false,
      configurable: true
    });
    return arr;
  };

  /** Lists as a program reads them, until the next change: each of its reads would otherwise copy every item. */
  const listCopies = new Map<string, { revision: number; items: SharedListItem[] }>();
  const copyList = (key: string): SharedListItem[] =>
    doc.getList(key).items().map(({ id, value }) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? { ...(value as Record<string, unknown>), $id: id }
        : (value as SharedListItem) // A text or a number is given as it is, without identity
    );

  const app: WeaveAppInstance = {
    name: options.name,
    room: options.room,
    nodeId,
    doc,
    network,
    ready,
    line: undefined,
    get effectCount() {
      return effects.size;
    },
    get me() {
      return {
        id: nodeId,
        user: identity.user,
        name: identity.name,
        color: presence.color,
        online: network.online,
        isHost: isSettled && presence.isHost()
      };
    },
    get peers(): PeersList {
      return makePeersList();
    },

    imageOf(name: unknown): string | undefined {
      // Never the name itself: it can come from another peer, and would make the browser call the address it gives
      const { images = {} } = options;
      return typeof name === "string" && Object.hasOwn(images, name) ? images[name] : undefined;
    },
    getShared(key: string): unknown {
      return doc.root.get(key).value();
    },
    setShared(key: string, value: unknown): void {
      switch (doc.root.get(key).kind) {
        case "pn-counter":
          doc.setCounter(key, Number(value));
          return;
        case "crdt-map":
          if (!value || typeof value !== "object" || Array.isArray(value)) {
            throw new Error(`Shared object '${key}' can only be assigned another object.`);
          }
          doc.mapAssign(key, value as Record<string, unknown>);
          return;
        case "or-list": {
          doc.listReplace(key, toListEntries(value, doc.getList(key).items()));
          return;
        }
        default:
          doc.set(key, value);
      }
    },
    addShared(key: string, amount: number): void {
      doc.add(key, amount);
    },
    editText(
      at: TextPath,
      after: string | null,
      remove: readonly string[],
      insert: string,
      onEdited?: (added: string[]) => void
    ): void {
      app.batch(() => {
        const added = doc.textEdit(at, after, remove, insert);
        onEdited?.(added);
      });
    },
    setSharedField(key: string, field: string, value: unknown): void {
      doc.mapSetField(key, field, value);
    },
    addSharedField(key: string, field: string, amount: number): void {
      doc.mapAddField(key, field, amount);
    },
    getSharedList(key: string): SharedListItem[] {
      let copy = listCopies.get(key);
      if (copy?.revision !== doc.revision) {
        copy = { revision: doc.revision, items: copyList(key) };
        listCopies.set(key, copy);
      }
      return copy.items.slice(); // `sort` and `reverse` change the list they are called on
    },
    getSharedIds(key: string): string[] {
      return doc.getList(key).items().map((item) => item.id);
    },
    itemId(key: string, itemOrId: unknown): string {
      if (hasIdentity(itemOrId)) return itemOrId.$id;
      const list = doc.getList(key);
      if (typeof itemOrId === "string" && list.has(itemOrId)) return itemOrId;
      return list.items().find((item) => Object.is(item.value, itemOrId))?.id ?? "";
    },
    pushShared(key: string, item: unknown): string {
      return doc.listPush(key, item);
    },
    insertShared(key: string, index: number, item: unknown): string {
      return doc.listInsert(key, index, item);
    },
    moveShared(key: string, itemOrId: unknown, index: number): void {
      doc.listMove(key, app.itemId(key, itemOrId), index);
    },
    removeShared(key: string, itemOrId: unknown): void {
      const id = app.itemId(key, itemOrId);
      if (id) {
        doc.listRemove(key, id);
      }
    },
    setItemField(listKey: string, itemId: string, field: string, value: unknown): void {
      doc.listSetItemField(listKey, itemId, field, value);
    },
    addItemField(listKey: string, itemId: string, field: string, amount: number): void {
      doc.listAddItemField(listKey, itemId, field, amount);
    },

    getLocal(key: string): unknown {
      return localState[key];
    },
    setLocal(key: string, value: unknown): void {
      if (localState[key] === value) return;
      localState[key] = value;
      notifyAll();
    },

    setName(name: string): void {
      identity.rename(name);
      nameChanged();
    },

    getPresence(key: string): unknown {
      if (effectDepth > 0) watched.presence = true;
      return presence.get(key);
    },
    setPresence(key: string, value: unknown): void {
      presence.set(key, value);
      // A pointer moves all the time: the view is only refreshed if it shows what this peer sends
      if (watched.presence) notifyAll();
    },
    getPeers(): PeersList {
      return makePeersList();
    },

    get keys() {
      if (effectDepth > 0) watched.keys = true;
      return keys;
    },
    setKeys(next): void {
      keys = next;
      if (watched.keys) notifyAll();
    },

    batch(fn: () => void): void {
      batchDepth++;
      try {
        doc.batch(fn);
      } finally {
        batchDepth--;
        if (batchDepth === 0 && notifyAfterBatch) {
          notifyAfterBatch = false;
          notifyAll();
        }
      }
    },

    undo: () => history.undo(),
    redo: () => history.redo(),
    asOneStep(fn: () => void, gesture?: object): void {
      history.asOneStep(fn, gesture);
    },

    setOnline(online: boolean): void {
      network.online = online;
      if (online) {
        network.pendingOps = 0;
        doc.requestSync();
        presence.broadcast(true);
      }
      notifyAll();
    },

    requestSync(): void {
      doc.requestSync();
      presence.broadcast(true);
    },

    flushStorage,

    effect(fn: () => void): () => void {
      effects.add(fn);
      const dispose = () => {
        effects.delete(fn);
      };
      activeScope?.add(dispose);
      if (app.line !== undefined) lines.set(fn, app.line);
      tryEffect(fn);
      return dispose;
    },

    createScope(fn: () => void): () => void {
      const scope = new Set<() => void>();
      const prev = activeScope;
      activeScope = scope;
      try {
        fn();
      } finally {
        activeScope = prev;
      }
      return () => {
        for (const dispose of scope) dispose();
        scope.clear();
      };
    },

    onDispose(fn: () => void): void {
      (activeScope ?? rootScope).add(fn);
    },

    destroy(): void {
      if (destroyed) return;
      if (pendingSave) {
        void flushStorage();
      } else if (saveTimer !== undefined) {
        clearTimeout(saveTimer);
        saveTimer = undefined;
      }
      destroyed = true;
      for (const dispose of rootScope) dispose();
      unsubscribeStatus?.();
      effects.clear();
      presence.destroy();
      doc.detachTransport();
    }
  };

  if (options.storage && typeof document !== "undefined" && typeof document.addEventListener === "function") {
    const saveNow = (): void => {
      if (pendingSave) void flushStorage();
    };
    // The last events that a phone gives for sure to a page being closed
    document.addEventListener("visibilitychange", saveNow);
    addEventListener("pagehide", saveNow);
    rootScope.add(() => {
      document.removeEventListener("visibilitychange", saveNow);
      removeEventListener("pagehide", saveNow);
    });
  }

  if (options.transport) {
    const settling = setTimeout(() => {
      isSettled = true;
      notifyAll();
    }, options.hostDelayMs ?? 1000);
    (settling as unknown as { unref?: () => void }).unref?.();
    rootScope.add(() => clearTimeout(settling));
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      const onVisibility = (): void => presence.setAway(document.hidden);
      document.addEventListener("visibilitychange", onVisibility);
      rootScope.add(() => document.removeEventListener("visibilitychange", onVisibility));
      onVisibility();
    }
  }

  return app;
}
