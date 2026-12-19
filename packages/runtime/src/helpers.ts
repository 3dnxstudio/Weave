/** Pure helper functions called by code generated from `@weave/compiler`. */

export function count(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (typeof value === "string") return value.length;
  if (value && typeof value === "object" && "count" in value && typeof (value as { count: unknown }).count === "number") {
    return (value as { count: number }).count;
  }
  return 0;
}

/** Same rule as `isForbiddenName` in `@weave/compiler`, which checks names written in the source. */
export function isForbiddenKey(name: string): boolean {
  return name === "constructor" || name === "prototype" || name.startsWith("__");
}

/**
 * Checks the key of a computed access (`obj[expr]`), whose value the compiler cannot know.
 * The key is converted only once and returned as a primitive: an object key could otherwise yield a
 * harmless name when checked, then `"constructor"` when used.
 */
export function key(value: unknown): string | number {
  if (typeof value === "number") return value;
  const name = String(value);
  if (isForbiddenKey(name)) {
    throw new Error(`Access to '${name}' is not allowed: it could give access to JavaScript internals.`);
  }
  return name;
}

/**
 * Returns a copy of `root` with the value at `path` replaced (copy-on-write along the path).
 * Field writes on `local` and `presence` objects go through it so every change is observed.
 */
export function setPath(root: unknown, path: ReadonlyArray<string | number>, value: unknown): unknown {
  if (path.length === 0) return value;
  if (!root || typeof root !== "object") {
    throw new Error(`Cannot write field '${String(path[0])}' on a value that is not an object.`);
  }
  const [first, ...rest] = path as [string | number, ...Array<string | number>];
  const field = key(first);
  const copy = (Array.isArray(root) ? [...root] : { ...root }) as Record<string | number, unknown>;
  copy[field] = setPath(copy[field], rest, value);
  return copy;
}

export function contains(target: unknown, needle: unknown): boolean {
  if (typeof target === "string") {
    const q = String(needle ?? "");
    if (q === "") return true;
    return target.toLowerCase().includes(q.toLowerCase());
  }
  if (Array.isArray(target)) {
    return target.includes(needle);
  }
  return false;
}
