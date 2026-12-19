import { WeaveDoc, type PeerState } from "@weave/crdt";
import { PresenceManager } from "./presence.js";
import type {
  CreateAppOptions,
  NetworkStatus,
  PeersList,
  SharedListItem,
  WeaveAppInstance
} from "./types.js";

const PALETTE = ["#6366f1", "#ec4899", "#10b981", "#f59e0b", "#06b6d4", "#8b5cf6"];

function pickColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length]!;
}

/** Creates a complete Weave application instance (CRDT + local + presence + reactivity). */
export function createApp(options: CreateAppOptions): WeaveAppInstance {
  const nodeId = options.nodeId ?? `peer-${Math.random().toString(36).slice(2, 8)}`;
  const userName = options.userName ?? nodeId;
  const userColor = options.userColor ?? pickColor(nodeId);

  const localState: Record<string, unknown> = { ...options.schema.local };
  const effects = new Set<() => void>();
  const network: NetworkStatus = { online: true, latencyMs: 0, pendingOps: 0 };

  let notifyScheduled = false;
  const notifyAll = (): void => {
    if (notifyScheduled) return;
    notifyScheduled = true;
    // Synchronous flush for deterministic reactivity across DOM and headless tests
    try {
      for (const fn of effects) {
        fn();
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
    now: options.now
  });

  doc.subscribe(() => {
    if (!network.online) {
      network.pendingOps += 1;
    }
    notifyAll();
  });

  const presence = new PresenceManager({
    room: options.room,
    nodeId,
    name: userName,
    color: userColor,
    initial: options.schema.presence,
    transport: options.transport,
    throttleMs: options.presenceThrottleMs,
    now: options.now,
    onChange: notifyAll
  });

  const makePeersList = (): PeersList => {
    const arr = presence.getPeers() as PeerState[] & { count: number };
    Object.defineProperty(arr, "count", {
      value: arr.length,
      enumerable: false,
      configurable: true
    });
    return arr;
  };

  const app: WeaveAppInstance = {
    name: options.name,
    room: options.room,
    nodeId,
    doc,
    network,
    get me() {
      return {
        id: nodeId,
        name: userName,
        color: userColor,
        online: network.online
      };
    },
    get peers(): PeersList {
      return makePeersList();
    },

    getShared(key: string): unknown {
      return doc.root.get(key).value();
    },
    setShared(key: string, value: unknown): void {
      doc.set(key, value);
    },
    addShared(key: string, amount: number): void {
      doc.add(key, amount);
    },
    getSharedList(key: string): SharedListItem[] {
      const list = doc.getList(key);
      return list.items().map((entry) => {
        if (entry.value && typeof entry.value === "object" && !Array.isArray(entry.value)) {
          return { ...(entry.value as Record<string, unknown>), $id: entry.id };
        }
        return { $id: entry.id, value: entry.value };
      });
    },
    pushShared(key: string, item: unknown): string {
      return doc.listPush(key, item);
    },
    insertShared(key: string, index: number, item: unknown): string {
      return doc.listInsert(key, index, item);
    },
    removeShared(key: string, itemOrId: unknown): void {
      const id =
        typeof itemOrId === "string"
          ? itemOrId
          : itemOrId && typeof itemOrId === "object" && "$id" in itemOrId
            ? String((itemOrId as { $id: unknown }).$id)
            : "";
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

    getPresence(key: string): unknown {
      return presence.get(key);
    },
    setPresence(key: string, value: unknown): void {
      presence.set(key, value);
    },
    getPeers(): PeersList {
      return makePeersList();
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

    effect(fn: () => void): () => void {
      effects.add(fn);
      fn();
      return () => {
        effects.delete(fn);
      };
    },

    destroy(): void {
      effects.clear();
      presence.destroy();
      doc.detachTransport();
    }
  };

  return app;
}
