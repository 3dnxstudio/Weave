/**
 * Base-62 fractional order-key generator (strictly ASCII-ordered).
 * Enables arbitrary insertions between any two items without reindexing the list.
 */
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = ALPHABET.length; // 62

function charIndex(ch: string): number {
  const idx = ALPHABET.indexOf(ch);
  if (idx === -1) {
    throw new Error(`Invalid character in orderKey: '${ch}'`);
  }
  return idx;
}

/** Hashes a tie-breaker string into a deterministic 3-character suffix (never ending in '0'). */
function tieBreakerSuffix(tieBreaker: string): string {
  let hash = 2166136261;
  for (let i = 0; i < tieBreaker.length; i++) {
    hash ^= tieBreaker.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  let n = hash >>> 0;
  let out = "";
  for (let i = 0; i < 3; i++) {
    // 1..61 (never trailing '0', preserving density between adjacent keys)
    const idx = 1 + (n % (BASE - 1));
    out += ALPHABET[idx];
    n = Math.floor(n / (BASE - 1));
  }
  return out;
}

/**
 * Generates an order key strictly between `before` and `after` (or at the start/end).
 * Falls back cleanly if equal bounds are supplied.
 */
export function generateOrderKey(
  before: string | null,
  after: string | null,
  tieBreaker: string
): string {
  const a = before ?? "";
  let b = after ?? "";

  if (a !== "" && b !== "" && a >= b) {
    b = "";
  }

  let prefix = "";
  let i = 0;

  while (true) {
    const ia = i < a.length ? charIndex(a[i]!) : 0;
    const ib = b === "" ? BASE : i < b.length ? charIndex(b[i]!) : 0;

    if (ib - ia > 1) {
      const mid = Math.floor((ia + ib) / 2);
      const baseKey = prefix + ALPHABET[mid]!;
      return baseKey + tieBreakerSuffix(tieBreaker);
    }

    if (ib - ia === 1) {
      prefix += ALPHABET[ia]!;
      b = "";
      i++;
      continue;
    }

    // ia === ib: continue scanning shared prefix
    prefix += ALPHABET[ia]!;
    i++;
  }
}
