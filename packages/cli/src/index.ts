#!/usr/bin/env node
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

/**
 * CLI entry point (see ticket M3-B1 in docs/07-dev-plan-m3.md for file-based check/dev/build).
 */
export function runCli(argv: string[]): number {
  const [command, source] = argv;
  if (!command || command === "--help" || command === "-h") {
    console.log("Usage: weave <check|dev|build> <file.wv>");
    return 0;
  }

  if (command === "check") {
    const res = checkSource(source ?? "");
    console.log(res.output);
    return res.ok ? 0 : 1;
  }

  console.log(`Command '${command}' is scheduled for M3 (see docs/07-dev-plan-m3.md).`);
  return 0;
}
