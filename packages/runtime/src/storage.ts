import { joinStates, type CRDTMapState } from "@weave/crdt";

/**
 * Pluggable async key-value store for persisting Weave CRDT document snapshots locally. The app always loads
 * before it saves, and what it saves then contains what it has loaded.
 */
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

/** Comes after the key of a room in the ones of its copies. Not allowed in the name of a room. */
const COPY = "\u0000";

/**
 * Browser offline persistence backed by IndexedDB.
 * Gracefully degrades to a no-op outside browser environments.
 *
 * Each open page keeps its own copy of the room, so that two tabs never erase what the other has saved, and
 * a page being closed can save without reading first. The next page to load joins the copies into its own.
 */
export class IndexedDBStorage implements StateStorage {
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private readonly copy = `${COPY}${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  private hasWarned = false;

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
          req.onerror = () => resolve(this.failed(req.error));
        } catch (error) {
          resolve(this.failed(error));
        }
      });
    }
    return this.dbPromise;
  }

  /** Nothing is worse than believing that something is saved: says it, once. */
  private failed(error: unknown): null {
    if (!this.hasWarned) console.warn("Weave cannot save this room in the browser.", error);
    this.hasWarned = true;
    return null;
  }

  /** Runs `work` in a single transaction, and resolves once it is written. */
  private async write(work: (store: IDBObjectStore, done: () => void) => void): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      const fail = (error: unknown): void => {
        this.failed(error);
        resolve();
      };
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.oncomplete = () => resolve();
        tx.onabort = () => fail(tx.error);
        // Without waiting for the answers: the page may be gone before they come
        work(tx.objectStore(STORE_NAME), () => tx.commit?.());
      } catch (error) {
        fail(error);
      }
    });
  }

  async load(key: string): Promise<CRDTMapState | null> {
    let joined: CRDTMapState | null = null;
    await this.write((store, done) => {
      // The key alone is the only copy that versions up to 0.15 have
      const range = IDBKeyRange.bound(key, `${key}${COPY}\uffff`);
      const keys = store.getAllKeys(range);
      const states = store.getAll(range);
      states.onsuccess = () => {
        const copies = states.result as CRDTMapState[];
        joined = copies.length > 0 ? copies.reduce((a, b) => joinStates(a, b)) : null;
        // In the same transaction: a page still open cannot save between the reading and the deletion of its copy
        for (const each of keys.result) store.delete(each);
        if (joined) store.put(joined, key + this.copy);
        done();
      };
    });
    return joined;
  }

  async save(key: string, state: CRDTMapState): Promise<void> {
    const plain = JSON.parse(JSON.stringify(state)) as CRDTMapState;
    await this.write((store, done) => {
      store.put(plain, key + this.copy);
      done();
    });
  }

  async clear(key: string): Promise<void> {
    await this.write((store, done) => {
      store.delete(key);
      store.delete(IDBKeyRange.bound(key + COPY, `${key}${COPY}\uffff`));
      done();
    });
  }
}
