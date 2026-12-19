import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compile, formatDiagnostic } from "../src/index.js";

const EXAMPLES_DIR = resolve(process.cwd(), "examples");

describe("@weave/compiler — Reference examples", () => {
  it("compiles examples/ideas.wv and infers exact CRDT schema (votes -> pn-counter)", () => {
    const source = readFileSync(resolve(EXAMPLES_DIR, "ideas.wv"), "utf8");
    const result = compile(source);

    expect(result.ok, result.diagnostics.map((d) => formatDiagnostic(source, d)).join("\n")).toBe(true);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);

    expect(result.schema).toEqual({
      shared: {
        title: { kind: "lww", initial: "Product Brainstorm" },
        notes: {
          kind: "or-list",
          item: {
            kind: "crdt-map",
            fields: {
              text: { kind: "lww", initial: "" },
              votes: { kind: "pn-counter", initial: 0 },
              author: { kind: "lww", initial: "" }
            }
          }
        }
      },
      local: {
        draft: "",
        filter: ""
      },
      presence: {
        cursor: { x: 0, y: 0 }
      }
    });

    expect(result.code).toContain('app.addItemField("notes", note.$id, "votes", 1)');
    expect(result.code).toContain('app.setPresence("cursor"');
    expect(result.code).toContain('app.removeShared("notes", note)');
  });

  it("compiles examples/groceries.wv and infers qty -> pn-counter (initial = 1)", () => {
    const source = readFileSync(resolve(EXAMPLES_DIR, "groceries.wv"), "utf8");
    const result = compile(source);

    expect(result.ok, result.diagnostics.map((d) => formatDiagnostic(source, d)).join("\n")).toBe(true);
    expect(result.schema.shared.items).toEqual({
      kind: "or-list",
      item: {
        kind: "crdt-map",
        fields: {
          name: { kind: "lww", initial: "" },
          qty: { kind: "pn-counter", initial: 1 },
          done: { kind: "lww", initial: false }
        }
      }
    });
  });

  it("compiles examples/stickies.wv with canvas, dblclick, and drag handlers", () => {
    const source = readFileSync(resolve(EXAMPLES_DIR, "stickies.wv"), "utf8");
    const result = compile(source);

    expect(result.ok, result.diagnostics.map((d) => formatDiagnostic(source, d)).join("\n")).toBe(true);
    expect(result.schema.shared.stickies).toEqual({
      kind: "or-list",
      item: {
        kind: "crdt-map",
        fields: {
          x: { kind: "lww", initial: "" },
          y: { kind: "lww", initial: "" },
          text: { kind: "lww", initial: "New note" },
          color: { kind: "lww", initial: "" }
        }
      }
    });
    expect(result.code).toContain('"dblclick"');
    expect(result.code).toContain('"drag"');
  });

  it("compiles slider and select components with proper binding order", () => {
    const source = `
app "Controls"
shared volume = 50
shared priority = "Medium"
view {
  slider(bind: volume, min: 0, max: 100, step: 5)
  select(bind: priority, options: ["Low", "Medium", "High"])
}
`;
    const result = compile(source);
    expect(result.ok, result.diagnostics.map((d) => formatDiagnostic(source, d)).join("\n")).toBe(true);
    expect(result.code).toContain("rt.bindNumber(");
    expect(result.code).toContain("rt.bindOptions(");
    // bindOptions must be emitted before bindValue so initial selection succeeds
    expect(result.code.indexOf("rt.bindOptions(")).toBeLessThan(result.code.indexOf("rt.bindValue("));
  });
});

describe("@weave/compiler — Static rules and diagnostics (E001–E005, W001–W002)", () => {
  it("E001: forbids mutating a peer from `peers`", () => {
    const source = `
app "Test E001"
presence cursor = { x: 0, y: 0 }
view {
  for p in peers {
    button("Mutate", on click: p.cursor.x = 0)
  }
}
`;
    const result = compile(source);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((d) => d.code === "E001")).toBe(true);
    const formatted = formatDiagnostic(source, result.diagnostics[0]!, "hack.wv");
    expect(formatted).toContain("Error [E001]");
    expect(formatted).toContain("hack.wv:");
  });

  it("E002: detects conflicting CRDT inference (= mixed with +=) and accepts @lww/@counter", () => {
    const conflictSource = `
app "Test E002"
shared score = 0
action inc() { score += 1 }
action reset() { score = 0 }
view { text("\${score}") }
`;
    const bad = compile(conflictSource);
    expect(bad.ok).toBe(false);
    expect(bad.diagnostics.some((d) => d.code === "E002")).toBe(true);

    const explicitLww = conflictSource.replace("shared score = 0", "shared score @lww = 0");
    const ok = compile(explicitLww);
    expect(ok.ok).toBe(true);
    expect(ok.schema.shared.score).toEqual({ kind: "lww", initial: 0 });
  });

  it("E003: forbids direct state mutations inside view", () => {
    const source = `
app "Test E003"
shared count = 0
view {
  count += 1
}
`;
    const result = compile(source);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((d) => d.code === "E003")).toBe(true);
  });

  it("E004: detects unknown variables", () => {
    const source = `
app "Test E004"
view {
  text(missingVar)
}
`;
    const result = compile(source);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((d) => d.code === "E004")).toBe(true);
  });

  it("E005: forbids non-deterministic calls inside computed", () => {
    const source = `
app "Test E005"
computed dice = random()
view {
  text("\${dice}")
}
`;
    const result = compile(source);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((d) => d.code === "E005")).toBe(true);
  });

  it("W001: warns when a shared variable is never read", () => {
    const source = `
app "Test W001"
shared ghost = 0
view {
  text("Hello")
}
`;
    const result = compile(source);
    expect(result.ok).toBe(true);
    expect(result.diagnostics.some((d) => d.code === "W001" && d.severity === "warning")).toBe(true);
  });

  it("W002: warns when a shared variable is mutated inside on move (60 Hz)", () => {
    const source = `
app "Test W002"
shared pos = { x: 0, y: 0 }
view on move(e) -> pos = { x: e.x, y: e.y } {
  text("\${pos.x}")
}
`;
    const result = compile(source);
    expect(result.ok).toBe(true);
    expect(result.diagnostics.some((d) => d.code === "W002" && d.severity === "warning")).toBe(true);
  });
});
