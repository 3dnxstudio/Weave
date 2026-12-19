/**
 * Base-62 fractional order-key generator (strictly ASCII-ordered).
 * Enables arbitrary insertions between any two items without reindexing the list.
 *
 * Keys stay short under sequential inserts because the leading digits double as a counter:
 * a run of `r` extreme digits ('z' when appending, '0' when prepending) gives the magnitude,
 * followed by `counterWidth(r)` digits that are incremented or decremented by one per insert.
 *
 *   V… W… X… … y… | z00… z01… … zyz… | zz000… zz001… …
 *
 * This only decides which key is *picked*. Any string over ALPHABET is a valid bound, so keys from
 * earlier versions (which halved the remaining space on each append) sort and mix with new ones.
 */
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = ALPHABET.length; // 62
const FIRST = ALPHABET[0]!;
const LAST = ALPHABET[BASE - 1]!;
const TIE_BREAKER_LENGTH = 3;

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
  for (let i = 0; i < TIE_BREAKER_LENGTH; i++) {
    // 1..61 (never trailing '0', preserving density between adjacent keys)
    const idx = 1 + (n % (BASE - 1));
    out += ALPHABET[idx];
    n = Math.floor(n / (BASE - 1));
  }
  return out;
}

/**
 * Digits in a counter that follows a run of `run` extreme digits. The cap keeps appends short after
 * old-format keys, whose runs can be hundreds of digits long; 5 digits already count ~900 million.
 */
function counterWidth(run: number): number {
  return 1 + Math.min(run, 4);
}

/** Splits off the leading run of `extreme` digits and reads the counter digits that follow it. */
function readCounter(key: string, extreme: string): { run: number; digits: number[] } {
  let run = 0;
  while (key[run] === extreme) run++;
  const width = counterWidth(run);
  const digits = [...key.slice(run, run + width).padEnd(width, FIRST)].map(charIndex);
  return { run, digits };
}

function encodeDigits(digits: number[]): string {
  return digits.map((d) => ALPHABET[d]!).join("");
}

/** Smallest counter step above `key` (with no upper bound). */
function stepAfter(key: string): string {
  if (key === "") return ALPHABET[BASE >> 1]!;

  const { run, digits } = readCounter(key, LAST);
  let i = digits.length - 1;
  while (digits[i] === BASE - 1) digits[i--] = 0;
  digits[i]!++; // digits[0] is never LAST, so the carry always stops inside the counter

  // A leading LAST would read as part of the run: move to the next magnitude instead.
  if (digits[0] === BASE - 1) {
    return LAST.repeat(run + 1) + FIRST.repeat(counterWidth(run + 1));
  }
  return LAST.repeat(run) + encodeDigits(digits);
}

/** Smallest counter step below `key` (with no lower bound). `key` must contain a non-'0' digit. */
function stepBefore(key: string): string {
  const { run, digits } = readCounter(key, FIRST);
  let i = digits.length - 1;
  while (digits[i] === 0) digits[i--] = BASE - 1;
  digits[i]!--; // digits[0] is never FIRST, so the borrow always stops inside the counter

  if (digits[0] === 0) {
    return FIRST.repeat(run + 1) + LAST.repeat(counterWidth(run + 1));
  }
  return FIRST.repeat(run) + encodeDigits(digits);
}

/** Halfway between `key` and the end of the key space. */
function halfwayAfter(key: string): string {
  let run = 0;
  while (key[run] === LAST) run++;
  const low = run < key.length ? charIndex(key[run]!) : 0;
  return LAST.repeat(run) + ALPHABET[(low + BASE) >> 1]!;
}

/** Picks a digit string strictly between `a` and `b`, where "" means unbounded. */
function keyBetween(a: string, b: string): string {
  if (b === "") return stepAfter(a);

  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (i === a.length) return a + stepBefore(b.slice(i));

  const low = charIndex(a[i]!);
  const high = charIndex(b[i]!);
  if (high - low > 1) return a.slice(0, i) + ALPHABET[(low + high) >> 1]!;

  // Adjacent digits: keep a's digit, after which anything above the rest of `a` is below `b`.
  // If only a's tie-breaker is left, open the new level halfway to leave room on both sides;
  // past that, count, so that a run of inserts at one spot stays as short as a run of appends.
  const head = a.slice(0, i + 1);
  const rest = a.slice(i + 1);
  return head + (rest.length > TIE_BREAKER_LENGTH ? stepAfter(rest) : halfwayAfter(rest));
}

/**
 * Generates an order key strictly between `before` and `after` (or at the start/end).
 * Generated keys never end in '0', so there is always room between two distinct ones.
 * If no key fits (equal or inverted bounds), falls back to a key after `before`.
 */
export function generateOrderKey(
  before: string | null,
  after: string | null,
  tieBreaker: string
): string {
  const a = before ?? "";
  let b = after ?? "";

  // Nothing sorts between "V" and "V0": a trailing '0' adds no room, so compare without it.
  while (b.endsWith(FIRST)) b = b.slice(0, -1);
  if (a >= b) b = "";

  return keyBetween(a, b) + tieBreakerSuffix(tieBreaker);
}
