#!/usr/bin/env node
import { compile } from "@weave/compiler";

export function runCli(argv: string[]): number {
  const [command, file] = argv;
  if (!command || command === "--help" || command === "-h") {
    console.log("Usage: weave <check|dev|build> <fichier.wv>");
    return 0;
  }

  if (command === "check") {
    const result = compile(file ?? "");
    console.log(result.ok ? "OK" : `${result.diagnostics.length} erreur(s)`);
    return result.ok ? 0 : 1;
  }

  console.log(`Commande '${command}' prévue aux jalons J1–J3.`);
  return 0;
}
