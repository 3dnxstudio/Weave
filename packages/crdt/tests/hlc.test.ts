import { describe, expect, it } from "vitest";
import { compareHLC, createHLC, receiveHLC, tickHLC } from "../src/hlc.js";

describe("HLC (Hybrid Logical Clock)", () => {
  it("est strictement monotone même si l'horloge système recule", () => {
    const c0 = createHLC("alice", 1000);
    const c1 = tickHLC(c0, 1000);
    const c2 = tickHLC(c1, 900);

    expect(compareHLC(c0, c1)).toBeLessThan(0);
    expect(compareHLC(c1, c2)).toBeLessThan(0);
    expect(c2).toEqual({ ts: 1000, count: 2, node: "alice" });
  });

  it("rattrape une horloge distante en avance lors d'un receive", () => {
    const local = createHLC("alice", 1000);
    const remote = { ts: 5000, count: 3, node: "bob" };
    const merged = receiveHLC(local, remote, 1010);

    expect(merged).toEqual({ ts: 5000, count: 4, node: "alice" });
    expect(compareHLC(remote, merged)).toBeLessThan(0);
  });

  it("départage deux événements strictement simultanés par nodeId", () => {
    const a = { ts: 2000, count: 0, node: "alice" };
    const b = { ts: 2000, count: 0, node: "bob" };

    expect(compareHLC(a, b)).toBeLessThan(0);
    expect(compareHLC(b, a)).toBeGreaterThan(0);
    expect(compareHLC(a, a)).toBe(0);
  });
});
