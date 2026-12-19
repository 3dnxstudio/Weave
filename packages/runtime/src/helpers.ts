/** Pure helper functions called by code generated from `@weave/compiler`. */

export function count(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (typeof value === "string") return value.length;
  if (value && typeof value === "object" && "count" in value && typeof (value as { count: unknown }).count === "number") {
    return (value as { count: number }).count;
  }
  return 0;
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
