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
    `✓ ${fileName} compilé avec succès.`,
    sharedSummary ? `Schéma CRDT inféré :\n${sharedSummary}` : "Aucun état shared déclaré."
  ];
  if (formatted) {
    lines.push("", formatted);
  }
  return { ok: true, output: lines.join("\n") };
}

export function runCli(argv: string[]): number {
  const [command, source] = argv;
  if (!command || command === "--help" || command === "-h") {
    console.log("Usage: weave <check|dev|build> <fichier.wv>");
    return 0;
  }

  if (command === "check") {
    const res = checkSource(source ?? "");
    console.log(res.output);
    return res.ok ? 0 : 1;
  }

  console.log(`Commande '${command}' prévue au jalon J3.`);
  return 0;
}
