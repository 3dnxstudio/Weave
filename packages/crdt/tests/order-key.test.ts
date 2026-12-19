import { describe, expect, it } from "vitest";
import {
  createNodeFromSchema,
  generateOrderKey,
  ORList,
  VirtualNetwork,
  WeaveDoc,
  type CRDTFieldSchema,
  type ORListState
} from "../src/index.js";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

type Generator = typeof generateOrderKey;

/**
 * Frozen copy of the v0.2.0 generator, which halves the remaining space on every insert.
 * Stands in for keys already saved in IndexedDB and for older peers in the same room.
 */
const generateLegacyKey: Generator = (before, after, tieBreaker) => {
  let hash = 2166136261;
  for (let i = 0; i < tieBreaker.length; i++) {
    hash ^= tieBreaker.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  let n = hash >>> 0;
  let suffix = "";
  for (let i = 0; i < 3; i++) {
    suffix += ALPHABET[1 + (n % 61)];
    n = Math.floor(n / 61);
  }

  const a = before ?? "";
  let b = after ?? "";
  if (a !== "" && b !== "" && a >= b) b = "";
  let prefix = "";
  for (let i = 0; ; i++) {
    const ia = i < a.length ? ALPHABET.indexOf(a[i]!) : 0;
    const ib = b === "" ? 62 : i < b.length ? ALPHABET.indexOf(b[i]!) : 0;
    if (ib - ia > 1) return prefix + ALPHABET[Math.floor((ia + ib) / 2)]! + suffix;
    if (ib - ia === 1) b = "";
    prefix += ALPHABET[ia]!;
  }
};

/** Deterministic PRNG (Mulberry32) so any failure is reproducible from its seed. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Inserts one key at `index`, checking that it sorts strictly between its neighbours. */
function insertKey(keys: string[], index: number, tieBreaker: string, generate: Generator): string {
  const before = keys[index - 1] ?? null;
  const after = keys[index] ?? null;
  const key = generate(before, after, tieBreaker);
  // Plain comparisons: expect() on every insert would dominate the run time.
  if ((before !== null && !(before < key)) || (after !== null && !(key < after))) {
    throw new Error(`'${key}' is not strictly between '${before}' and '${after}'`);
  }
  if (!/^[0-9A-Za-z]*[1-9A-Za-z]$/.test(key)) {
    throw new Error(`'${key}' is not a valid order key`);
  }
  keys.splice(index, 0, key);
  return key;
}

function buildKeys(
  count: number,
  indexFor: (length: number) => number,
  generate: Generator = generateOrderKey,
  keys: string[] = []
): string[] {
  for (let i = 0; i < count; i++) insertKey(keys, indexFor(keys.length), `item-${i}`, generate);
  return keys;
}

const longest = (keys: string[]): number => Math.max(...keys.map((k) => k.length));

describe("order-key length", () => {
  it("stays bounded after several thousand appends or prepends", () => {
    const ends: Array<(length: number) => number> = [(length) => length, () => 0];
    for (const indexFor of ends) {
      expect(longest(buildKeys(3_000, indexFor))).toBeLessThanOrEqual(6);
      expect(longest(buildKeys(20_000, indexFor))).toBeLessThanOrEqual(8);
    }
  });

  it("stays bounded for long runs of inserts at one spot inside the list", () => {
    // Forward: each item goes after the previous one. Backward: each goes before the previous one.
    expect(longest(buildKeys(3_000, (n) => (n < 20 ? n : n - 10)))).toBeLessThanOrEqual(12);
    expect(longest(buildKeys(3_000, (n) => (n < 20 ? n : 10)))).toBeLessThanOrEqual(12);
  });

  it("stays short for inserts at random positions", () => {
    for (let seed = 1; seed <= 10; seed++) {
      const rng = mulberry32(seed);
      const keys = buildKeys(2_000, (n) => Math.floor(rng() * (n + 1)));
      expect(longest(keys), `seed=${seed}`).toBeLessThanOrEqual(24);
    }
  });

  it("stops growing when appending to or prepending before a long old-format list", () => {
    const ends: Array<(length: number) => number> = [(length) => length, () => 0];
    for (const indexFor of ends) {
      const keys = buildKeys(2_000, indexFor, generateLegacyKey);
      const legacyLongest = longest(keys);
      expect(legacyLongest).toBeGreaterThan(300);
      buildKeys(5_000, indexFor, generateOrderKey, keys);
      expect(longest(keys) - legacyLongest).toBeLessThanOrEqual(10);
    }
  });

  it("keeps WeaveDoc.listPush keys short and in push order", () => {
    const doc = new WeaveDoc({
      nodeId: "alice",
      room: "keys",
      schema: {
        notes: {
          kind: "or-list",
          item: { kind: "crdt-map", fields: { text: { kind: "lww", initial: "" } } }
        }
      },
      transport: new VirtualNetwork().createTransport("alice"),
      now: () => 1_700_000_000_000
    });
    const expected: string[] = [];
    for (let i = 0; i < 1_000; i++) {
      doc.listPush("notes", { text: `n${i}` });
      expected.push(`n${i}`);
    }

    const notes = doc.getList<{ text: string }>("notes");
    expect(notes.value().map((n) => n.text)).toEqual(expected);
    const keys = Object.values((notes.state() as ORListState).entries).map((e) => e.orderKey);
    expect(longest(keys)).toBeLessThanOrEqual(6);
  });
});

describe("order-key ordering", () => {
  it("inserts strictly between neighbours with old and new generators interleaved", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rng = mulberry32(seed);
      const legacyShare = [0, 0.1, 0.5, 0.9][seed % 4]!;
      const keys = buildKeys(Math.floor(rng() * 60), (n) => n, generateLegacyKey);
      let spot = 0;
      for (let i = 0; i < 300; i++) {
        const roll = rng();
        // Mix ends, uniform positions, and bursts around the previous insert.
        if (roll < 0.25) spot = keys.length;
        else if (roll < 0.4) spot = 0;
        else if (roll < 0.7) spot = Math.floor(rng() * (keys.length + 1));
        else if (roll < 0.85) spot = Math.min(spot + 1, keys.length);
        const generate = rng() < legacyShare ? generateLegacyKey : generateOrderKey;
        insertKey(keys, spot, `seed-${seed}-${i}`, generate);
      }
      expect([...keys].sort(), `seed=${seed}`).toEqual(keys);
      expect(new Set(keys).size, `seed=${seed}`).toBe(keys.length);
    }
  });

  it("finds room between arbitrary valid keys", () => {
    const rng = mulberry32(42);
    const randomKey = (): string => {
      let key = "";
      const length = Math.floor(rng() * 10);
      for (let i = 0; i < length; i++) {
        // Favour the extreme digits, where carries, borrows and magnitude changes happen.
        const roll = rng();
        key += roll < 0.3 ? "0" : roll < 0.6 ? "z" : roll < 0.7 ? "y" : roll < 0.8 ? "1" : ALPHABET[Math.floor(rng() * 62)]!;
      }
      return key + ALPHABET[1 + Math.floor(rng() * 61)]!;
    };
    for (let i = 0; i < 50_000; i++) {
      const bounds = [...new Set([randomKey(), randomKey()])].sort();
      for (let index = 0; index <= bounds.length; index++) {
        insertKey([...bounds], index, `t-${i}`, generateOrderKey);
      }
    }
  });

  it("is deterministic, and separates concurrent inserts at the same spot", () => {
    const bounds: Array<[string | null, string | null]> = [
      [null, null],
      ["Vabc", null],
      [null, "Vabc"],
      ["Vabc", "Wabc"]
    ];
    for (const [before, after] of bounds) {
      const alice = generateOrderKey(before, after, "alice");
      const bob = generateOrderKey(before, after, "bob");
      expect(generateOrderKey(before, after, "alice")).toBe(alice);
      expect(alice).not.toBe(bob);
      const [low, high] = [alice, bob].sort() as [string, string];
      insertKey([low, high], 1, "carol", generateOrderKey);
    }
  });

  it("falls back to a key after `before` when no key fits between the bounds", () => {
    const bounds: Array<[string, string]> = [
      ["Vabc", "Vabc"],
      ["Wabc", "Vabc"],
      ["V", "V0"],
      ["V", "V000"]
    ];
    for (const [before, after] of bounds) {
      expect(generateOrderKey(before, after, "t") > before).toBe(true);
    }
    expect(generateOrderKey(null, "000", "t")).not.toBe("");
  });
});

describe("ORList with colliding order keys", () => {
  it("inserts right after the tied items, not past the ones that follow", () => {
    const schema: CRDTFieldSchema = { kind: "lww", initial: "" };
    const list = new ORList<string>(schema, createNodeFromSchema);
    const entry = (id: string, orderKey: string): ORListState["entries"][string] => ({
      id,
      orderKey,
      item: { kind: "lww", value: id, clock: { ts: 1, count: 0, node: id } },
      deleted: false,
      deletedAt: null
    });
    list.merge({
      kind: "or-list",
      entries: { a: entry("a", "Vabc"), b: entry("b", "Vabc"), c: entry("c", "Vabd") }
    });

    list.insert(1, "new", { ts: 2, count: 0, node: "alice" });
    expect(list.value()).toEqual(["a", "b", "new", "c"]);
  });
});
