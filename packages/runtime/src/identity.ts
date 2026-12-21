/** Who uses the app. The same person can have several pages open, each one being a peer of its own. */
export interface UserIdentity {
  /** Stays the same from one page to the next. */
  readonly user: string;
  readonly name: string;
  rename(name: string): void;
  /** Calls `listener` when the name was changed from another page. */
  onRename?(listener: () => void): () => void;
}

const KEY = "weave:me";
const MAX_NAME = 100;

const randomText = (length: number, alphabet: string): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) => alphabet[byte % alphabet.length]).join("");

export const cleanName = (name: unknown): string => String(name ?? "").slice(0, MAX_NAME);

/** For an app that keeps nothing, such as a test or the Playground. */
export function temporaryIdentity(user: string, name: string): UserIdentity {
  return {
    user,
    name,
    rename(next) {
      (this as { name: string }).name = cleanName(next);
    }
  };
}

/**
 * Identity kept in the browser, the same for all the Weave apps of a site. It is what the browser says, not a
 * proof: another peer can pretend to be anyone. `name` replaces the one that is kept, for this page only.
 */
export function browserIdentity(name?: string | null): UserIdentity {
  let shown = name ? cleanName(name) : undefined;
  let kept = { user: "", name: "" };
  const read = (): boolean => {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<typeof kept> | null;
      if (typeof saved?.user !== "string" || !saved.user) return false;
      kept = { user: saved.user, name: cleanName(saved.name) };
      return true;
    } catch {
      return false; // Not allowed on this page, or damaged
    }
  };
  const write = (): void => {
    try {
      localStorage.setItem(KEY, JSON.stringify(kept));
    } catch {
      // Kept until the page is closed
    }
  };
  if (!read()) {
    kept = { user: randomText(16, "0123456789abcdefghijklmnopqrstuv"), name: `Peer ${randomText(4, "ABCDEFGHJKLMNPQRSTUVWXYZ23456789")}` };
    write();
  }

  return {
    user: kept.user,
    get name() {
      return shown ?? kept.name;
    },
    rename(next) {
      shown = undefined;
      kept.name = cleanName(next);
      write();
    },
    onRename(listener) {
      const changed = ({ key }: StorageEvent): void => {
        if (key === KEY && shown === undefined && read()) listener();
      };
      addEventListener("storage", changed);
      return () => removeEventListener("storage", changed);
    }
  };
}
