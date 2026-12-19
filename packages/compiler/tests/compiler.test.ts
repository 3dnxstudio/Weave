import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compile, formatDiagnostic } from "../src/index.js";

const EXAMPLES_DIR = resolve(process.cwd(), "examples");

describe("@weave/compiler — Compilation des 3 exemples de référence", () => {
  it("compile examples/idees.wv et infère le schéma CRDT exact (votes -> pn-counter)", () => {
    const source = readFileSync(resolve(EXAMPLES_DIR, "idees.wv"), "utf8");
    const result = compile(source);

    expect(result.ok, result.diagnostics.map((d) => formatDiagnostic(source, d)).join("\n")).toBe(true);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);

    expect(result.schema).toEqual({
      shared: {
        titre: { kind: "lww", initial: "Brainstorming Produit" },
        notes: {
          kind: "or-list",
          item: {
            kind: "crdt-map",
            fields: {
              texte: { kind: "lww", initial: "" },
              votes: { kind: "pn-counter", initial: 0 },
              auteur: { kind: "lww", initial: "" }
            }
          }
        }
      },
      local: {
        brouillon: "",
        filtre: ""
      },
      presence: {
        curseur: { x: 0, y: 0 }
      }
    });

    expect(result.code).toContain('app.addItemField("notes", note.$id, "votes", 1)');
    expect(result.code).toContain('app.setPresence("curseur"');
    expect(result.code).toContain('app.removeShared("notes", note)');
  });

  it("compile examples/courses.wv et infère qte -> pn-counter (initial 1)", () => {
    const source = readFileSync(resolve(EXAMPLES_DIR, "courses.wv"), "utf8");
    const result = compile(source);

    expect(result.ok, result.diagnostics.map((d) => formatDiagnostic(source, d)).join("\n")).toBe(true);
    expect(result.schema.shared.articles).toEqual({
      kind: "or-list",
      item: {
        kind: "crdt-map",
        fields: {
          nom: { kind: "lww", initial: "" },
          qte: { kind: "pn-counter", initial: 1 },
          pris: { kind: "lww", initial: false }
        }
      }
    });
  });

  it("compile examples/postits.wv avec canvas, dblclick et drag", () => {
    const source = readFileSync(resolve(EXAMPLES_DIR, "postits.wv"), "utf8");
    const result = compile(source);

    expect(result.ok, result.diagnostics.map((d) => formatDiagnostic(source, d)).join("\n")).toBe(true);
    expect(result.schema.shared.postits).toEqual({
      kind: "or-list",
      item: {
        kind: "crdt-map",
        fields: {
          x: { kind: "lww", initial: "" },
          y: { kind: "lww", initial: "" },
          texte: { kind: "lww", initial: "Nouvelle note" },
          couleur: { kind: "lww", initial: "" }
        }
      }
    });
    expect(result.code).toContain('"dblclick"');
    expect(result.code).toContain('"drag"');
  });
});

describe("@weave/compiler — Règles statiques et diagnostics (E001–E005, W001–W002)", () => {
  it("E001 : interdit la mutation d'un pair issu de `peers`", () => {
    const source = `
app "Test E001"
presence curseur = { x: 0, y: 0 }
view {
  for p in peers {
    button("Hack", on click: p.curseur.x = 0)
  }
}
`;
    const result = compile(source);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((d) => d.code === "E001")).toBe(true);
    const formatted = formatDiagnostic(source, result.diagnostics[0]!, "hack.wv");
    expect(formatted).toContain("Erreur [E001]");
    expect(formatted).toContain("hack.wv:");
  });

  it("E002 : détecte un conflit d'inférence CRDT (= et += mélangés) et accepte @lww/@counter", () => {
    const conflictSource = `
app "Test E002"
shared score = 0
action plus() { score += 1 }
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

  it("E003 : interdit les mutations directes dans la view", () => {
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

  it("E004 : détecte une variable inconnue", () => {
    const source = `
app "Test E004"
view {
  text(inexistant)
}
`;
    const result = compile(source);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((d) => d.code === "E004")).toBe(true);
  });

  it("E005 : interdit les fonctions non déterministes dans computed", () => {
    const source = `
app "Test E005"
computed hasard = random()
view {
  text("\${hasard}")
}
`;
    const result = compile(source);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((d) => d.code === "E005")).toBe(true);
  });

  it("W001 : avertit quand une variable shared n'est jamais lue", () => {
    const source = `
app "Test W001"
shared fantome = 0
view {
  text("Bonjour")
}
`;
    const result = compile(source);
    expect(result.ok).toBe(true);
    expect(result.diagnostics.some((d) => d.code === "W001" && d.severity === "warning")).toBe(true);
  });

  it("W002 : avertit quand une variable shared est mutée dans on move (60 Hz)", () => {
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
