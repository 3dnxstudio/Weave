import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildFile, checkFile, startDevServer, type RunningDevServer } from "../src/index.js";

describe("@weave/cli — check, build, and dev", () => {
  let tempDir: string | undefined;
  let devServer: RunningDevServer | undefined;

  afterEach(async () => {
    if (devServer) {
      await devServer.close();
      devServer = undefined;
    }
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  it("checkFile verifies examples/ideas.wv and prints inferred CRDT schema", () => {
    const res = checkFile(resolve(process.cwd(), "examples/ideas.wv"));
    expect(res.ok).toBe(true);
    expect(res.output).toContain("ideas.wv compiled successfully");
    expect(res.output).toContain("notes: or-list");
  });

  it("buildFile outputs a self-contained single-file HTML bundle", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "weave-cli-build-"));
    const outPath = join(tempDir, "ideas.html");

    const res = await buildFile(resolve(process.cwd(), "examples/ideas.wv"), { outFile: outPath });
    expect(res.ok, res.output).toBe(true);
    expect(res.bytes).toBeGreaterThan(5_000);

    const html = readFileSync(outPath, "utf8");
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("<title>Live Ideas</title>");
    expect(html).toContain('<div id="weave-root"></div>');
    expect(html).toContain("<script>");
  });

  it("startDevServer serves compiled HTML over HTTP and WebSocket relay on the same port", async () => {
    devServer = await startDevServer(resolve(process.cwd(), "examples/ideas.wv"), {
      port: 0,
      host: "127.0.0.1"
    });

    const httpRes = await fetch(devServer.localUrl);
    expect(httpRes.status).toBe(200);
    const html = await httpRes.text();
    expect(html).toContain("<title>Live Ideas</title>");
    expect(html).toContain("/__weave_ws");

    // Verify WebSocket relay upgrades cleanly on the exact same port
    await new Promise<void>((resolveWs, rejectWs) => {
      const ws = new WebSocket(`${devServer!.relayUrl}?room=dev-test&nodeId=probe`);
      ws.onopen = () => {
        ws.close();
        resolveWs();
      };
      ws.onerror = (err) => rejectWs(err);
    });
  });
});
