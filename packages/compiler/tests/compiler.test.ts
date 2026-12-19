import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

describe("@weave/compiler", () => {
  it("expose un contrat compile() structuré prêt pour J1", () => {
    const result = compile('app "Demo"\nshared n = 0\nview { text("${n}") }');
    expect(result.ok).toBe(true);
    expect(result.diagnostics).toEqual([]);
    expect(result.schema).toEqual({ shared: {}, local: {}, presence: {} });
  });
});
