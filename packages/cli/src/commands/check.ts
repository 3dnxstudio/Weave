import { readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { compile, formatDiagnostics } from "@weave/compiler";
import { loadImages } from "../images.js";

/** `folder` is the one of the program, to look for its images. */
export function checkSource(source: string, fileName = "app.wv", folder?: string): { ok: boolean; output: string } {
  const result = compile(source);
  const missing = folder === undefined ? [] : loadImages(result, folder).diagnostics;
  const formatted = formatDiagnostics(source, [...result.diagnostics, ...missing], fileName);

  if (!result.ok || missing.length > 0) {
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
  return checkSource(source, basename(abs), dirname(abs));
}
