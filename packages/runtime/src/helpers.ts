/** Pure helper functions called by code generated from `@weave/compiler`. */

export function count(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (typeof value === "string") return value.length;
  if (value && typeof value === "object" && "count" in value && typeof (value as { count: unknown }).count === "number") {
    return (value as { count: number }).count;
  }
  return 0;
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
  const [key, ...rest] = path as [string | number, ...Array<string | number>];
  const copy = (Array.isArray(root) ? [...root] : { ...root }) as Record<string | number, unknown>;
  copy[key] = setPath(copy[key], rest, value);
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
