import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { compile, formatDiagnostics } from "@weave/compiler";

export function checkSource(source: string, fileName = "app.wv"): { ok: boolean; output: string } {
  const result = compile(source);
  const formatted = formatDiagnostics(source, result.diagnostics, fileName);

  if (!result.ok) {
    return { ok: false, output: formatted };
  }

  const sharedSummary = Object.entries(result.schema.shared)
    .map(([k, v]) => `  - ${k}: ${v.kind}`)
    .join("\n");

  const lines = [
    `✓ ${fileName} compiled successfully.`,
    sharedSummary ? `Inferred CRDT schema:\n${sharedSummary}` : "No shared state declared."
  ];
  if (formatted) {
    lines.push("", formatted);
  }
  return { ok: true, output: lines.join("\n") };
}

export function checkFile(filePath: string): { ok: boolean; output: string } {
  const abs = resolve(filePath);
  const source = readFileSync(abs, "utf8");
  return checkSource(source, basename(abs));
}
