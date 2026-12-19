import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { bundleWeaveToHtml } from "../bundler.js";

export interface BuildCommandOptions {
  outFile?: string;
  relayUrl?: string;
  persist?: boolean;
}

export interface BuildCommandResult {
  ok: boolean;
  outPath?: string;
  bytes?: number;
  output: string;
}

export async function buildFile(
  filePath: string,
  options: BuildCommandOptions = {}
): Promise<BuildCommandResult> {
  const absIn = resolve(filePath);
  const source = readFileSync(absIn, "utf8");
  const fileName = basename(absIn);

  const bundled = await bundleWeaveToHtml(source, {
    fileName,
    relayUrl: options.relayUrl,
    persist: options.persist ?? true,
    minify: true
  });

  if (!bundled.ok) {
    return { ok: false, output: bundled.diagnosticsText };
  }

  const outPath = resolve(options.outFile ?? "dist/index.html");
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, bundled.html, "utf8");

  const kb = (bundled.bytes / 1024).toFixed(1);
  const lines = [`✓ Built ${fileName} -> ${outPath} (${kb} kB standalone HTML)`];
  if (bundled.diagnosticsText) {
    lines.push("", bundled.diagnosticsText);
  }

  return {
    ok: true,
    outPath,
    bytes: bundled.bytes,
    output: lines.join("\n")
  };
}
