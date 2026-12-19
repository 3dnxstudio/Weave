import type { Diagnostic } from "./types.js";

/** Formate un diagnostic façon Rust/Elm avec extrait de ligne et soulignement. */
export function formatDiagnostic(source: string, diag: Diagnostic, fileName = "app.wv"): string {
  const lines = source.split(/\r?\n/);
  const lineText = lines[diag.span.line - 1] ?? "";
  const lineNum = String(diag.span.line);
  const gutter = " ".repeat(lineNum.length);
  const caretOffset = Math.max(0, diag.span.column - 1);
  const caretLen = Math.max(1, Math.min(diag.span.length, Math.max(1, lineText.length - caretOffset)));
  const label = diag.severity === "error" ? "Erreur" : "Avertissement";

  const out: string[] = [
    `${label} [${diag.code}] : ${diag.message}`,
    `  --> ${fileName}:${diag.span.line}:${diag.span.column}`,
    ` ${gutter} |`,
    ` ${lineNum} | ${lineText}`,
    ` ${gutter} | ${" ".repeat(caretOffset)}${"^".repeat(caretLen)}`
  ];

  if (diag.hint) {
    out.push(` ${gutter} = aide : ${diag.hint}`);
  }

  return out.join("\n");
}

export function formatDiagnostics(source: string, diagnostics: Diagnostic[], fileName = "app.wv"): string {
  return diagnostics.map((d) => formatDiagnostic(source, d, fileName)).join("\n\n");
}
