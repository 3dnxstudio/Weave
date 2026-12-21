import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { bundleWeaveToHtml } from "../bundler.js";

export interface BuildCommandOptions {
  outFile?: string;
  relayUrl?: string;
  /** Always encrypt the rooms, with a key in their link. Needs `relayUrl`. */
  e2e?: boolean;
  /** Connect the browsers directly when possible. Needs `relayUrl`. */
  p2p?: boolean;
  iceServers?: string[];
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
  const flag = options.e2e ? "--e2e" : options.p2p ? "--p2p" : undefined;
  if (flag && !options.relayUrl) {
    return { ok: false, output: `'${flag}' needs '--relay <url>': without a relay, nothing leaves the browser.` };
  }
  const absIn = resolve(filePath);
  const source = readFileSync(absIn, "utf8");
  const fileName = basename(absIn);

  const bundled = await bundleWeaveToHtml(source, {
    fileName,
    folder: dirname(absIn),
    relayUrl: options.relayUrl,
    e2e: options.e2e,
    p2p: options.p2p,
    iceServers: options.iceServers,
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
