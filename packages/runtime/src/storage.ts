import type { CRDTMapState } from "@weave/crdt";

/** Pluggable async key-value store for persisting Weave CRDT document snapshots locally. */
export interface StateStorage {
  load(key: string): Promise<CRDTMapState | null>;
  save(key: string, state: CRDTMapState): Promise<void>;
  clear(key: string): Promise<void>;
}

/** In-memory StateStorage implementation for deterministic tests and non-browser runtimes. */
export class MemoryStorage implements StateStorage {
  private readonly store = new Map<string, string>();

  async load(key: string): Promise<CRDTMapState | null> {
    const raw = this.store.get(key);
    if (!raw) return null;
    return JSON.parse(raw) as CRDTMapState;
  }

  async save(key: string, state: CRDTMapState): Promise<void> {
    this.store.set(key, JSON.stringify(state));
  }

  async clear(key: string): Promise<void> {
    this.store.delete(key);
  }
}

const DB_NAME = "weave-state";
const STORE_NAME = "docs";
const DB_VERSION = 1;

/**
 * Browser offline persistence backed by IndexedDB.
 * Gracefully degrades to a no-op outside browser environments.
 */
export class IndexedDBStorage implements StateStorage {
  private dbPromise: Promise<IDBDatabase | null> | null = null;

  private openDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === "undefined") {
      return Promise.resolve(null);
    }
    if (!this.dbPromise) {
      this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
        try {
          const req = indexedDB.open(DB_NAME, DB_VERSION);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
              db.createObjectStore(STORE_NAME);
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    }
    return this.dbPromise;
  }

  async load(key: string): Promise<CRDTMapState | null> {
    const db = await this.openDb();
    if (!db) return null;
    return new Promise<CRDTMapState | null>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = () => resolve((req.result as CRDTMapState | undefined) ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async save(key: string, state: CRDTMapState): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).put(JSON.parse(JSON.stringify(state)), key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async clear(key: string): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}
