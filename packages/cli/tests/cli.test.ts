import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, type NetworkInterfaceInfo } from "node:os";
import { join, resolve } from "node:path";
import jsqr from "jsqr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildFile,
  checkFile,
  lanAddresses,
  startDevServer,
  terminalQr,
  type DevServerOptions,
  type RunningDevServer
} from "../src/index.js";

// CommonJS: the function is either the module or its default export
const jsQR = (jsqr as unknown as { default?: typeof jsqr }).default ?? jsqr;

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

  it("only encrypts and connects directly an app that has a relay", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "weave-cli-e2e-"));
    const build = async (options: Parameters<typeof buildFile>[1]) => {
      const outFile = join(tempDir!, "app.html");
      const res = await buildFile(resolve(process.cwd(), "examples/ideas.wv"), { ...options, outFile });
      return res.ok ? readFileSync(outFile, "utf8") : res.output;
    };
    expect(await build({ e2e: true })).toContain("'--e2e' needs '--relay <url>'");
    expect(await build({})).not.toContain("AES-GCM");
    const creates = "replaceState(null";
    expect(await build({ relayUrl: "wss://relay.test" })).toContain("AES-GCM");
    expect(await build({ relayUrl: "wss://relay.test", e2e: true })).toContain(creates);

    expect(await build({ p2p: true })).toContain("'--p2p' needs '--relay <url>'");
    expect(await build({ relayUrl: "wss://relay.test" })).not.toContain("createDataChannel");
    const direct = await build({ relayUrl: "wss://relay.test", p2p: true, iceServers: ["stun:stun.test"] });
    expect(direct).toContain("createDataChannel");
    expect(direct).toContain("stun:stun.test");

    devServer = await startDevServer(resolve(process.cwd(), "examples/ideas.wv"), { port: 0, host: "127.0.0.1", e2e: true });
    expect(devServer.encryptedUrl).toMatch(/^http:\/\/localhost:\d+\/#key=[\w-]{43}$/);
    expect(await (await fetch(devServer.localUrl)).text()).toContain(creates);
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

describe("live reload", () => {
  const program = (title: string): string => `shared a = 1 view { title("${title}") text(a) }`;
  let folder: string;
  let file: string;
  let server: Awaited<ReturnType<typeof startDevServer>> | undefined;
  const reloads: number[] = [];

  const start = async (options: DevServerOptions = {}) => {
    server = await startDevServer(file, { ...options, port: 0, host: "127.0.0.1", onReload: (pages) => reloads.push(pages) });
    const received: string[] = [];
    const page = new WebSocket(`${server.relayUrl}?reload`);
    page.onmessage = ({ data }) => received.push(String(data));
    await vi.waitFor(() => expect(received).toHaveLength(1));
    const html = await (await fetch(server.localUrl)).text();
    return { received, html };
  };

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "weave-reload-"));
    file = join(folder, "app.wv");
    writeFileSync(file, program("one"));
    reloads.length = 0;
  });
  afterEach(async () => {
    await server?.close();
    server = undefined;
    rmSync(folder, { recursive: true, force: true });
  });

  it("gives a new version to open pages each time the program changes, however the editor saves it", async () => {
    const { received, html } = await start();
    expect(html).toContain(received[0]);

    writeFileSync(file, program("two"));
    await vi.waitFor(() => expect(received).toHaveLength(2));
    const copy = join(folder, "app.wv.tmp");
    writeFileSync(copy, program("three"));
    renameSync(copy, file);
    await vi.waitFor(() => expect(received).toHaveLength(3));
    expect(new Set(received).size).toBe(3);
    expect(await (await fetch(server!.localUrl)).text()).toContain(received[2]);
    expect(reloads).toEqual([1, 1]);
  });

  it("does nothing when another file changes, or when the same program is saved again", async () => {
    const { received } = await start();
    writeFileSync(join(folder, "other.wv"), program("two"));
    writeFileSync(file, program("one"));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(received).toHaveLength(1);
    writeFileSync(file, program("two")); // still listening
    await vi.waitFor(() => expect(received).toHaveLength(2));
  });

  it("also concerns the page of a program that does not compile, and a restarted server", async () => {
    const before = (await start()).received[0];
    await server!.close();
    expect((await start()).received[0]).toBe(before);
    await server!.close();
    expect((await start({ p2p: true })).received[0]).not.toBe(before);
    await server!.close();
    writeFileSync(file, "view { title( }");
    const { received, html } = await start();
    expect(received[0]).not.toBe(before);
    expect(html).toContain("Weave Compile Error");
    expect(html).toContain(received[0]);
  });
});

describe("opening the app on a phone", () => {
  it("prints a QR code that can be read", () => {
    const url = "http://192.168.100.200:3000";
    const rows = terminalQr(url)
      .split("\n")
      .map((line) => line.replace(/\x1b\[[\d;]*m/g, ""))
      .flatMap((line) => [[...line].map((c) => "\u2588\u2580".includes(c)), [...line].map((c) => "\u2588\u2584".includes(c))]);
    // As a camera sees it: 4 pixels per module, in the middle of a dark terminal
    const [scale, margin] = [4, 20];
    const size = rows[0]!.length * scale + 2 * margin;
    const height = rows.length * scale + 2 * margin;
    const pixels = new Uint8ClampedArray(size * height * 4).fill(255);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < size; x++) {
        const isDark = rows[Math.floor((y - margin) / scale)]?.[Math.floor((x - margin) / scale)] ?? true;
        if (isDark) pixels.fill(0, (y * size + x) * 4, (y * size + x) * 4 + 3);
      }
    }
    expect(jsQR(pixels, size, height, { inversionAttempts: "dontInvert" })?.data).toBe(url);
  });

  it("proposes the Wi-Fi before the networks of virtual machines", () => {
    const net = (address: string, internal = false) => [{ family: "IPv4", address, internal }] as NetworkInterfaceInfo[];
    expect(
      lanAddresses({
        "vEthernet (WSL)": net("172.28.0.1"),
        Loopback: net("127.0.0.1", true),
        "VirtualBox Host-Only": net("192.168.56.1"),
        Ethernet: net("10.0.0.5"),
        "Wi-Fi": net("192.168.1.20")
      })
    ).toEqual(["192.168.1.20", "10.0.0.5", "172.28.0.1", "192.168.56.1"]);
  });
});

it("only puts the built files, the README and the license in the npm packages", () => {
  const names = ["crdt", "compiler", "runtime", "relay", "cli"];
  const output = execSync(`npm pack --dry-run --json ${names.map((name) => `-w @weave/${name}`).join(" ")}`, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"]
  });
  const packages = JSON.parse(output) as Array<{ name: string; files: Array<{ path: string }> }>;
  expect(packages.map(({ name }) => name).sort()).toEqual(names.map((name) => `@weave/${name}`).sort());
  for (const { name, files } of packages) {
    const others = files.map(({ path }) => path).filter((path) => !path.startsWith("dist/"));
    expect(others.sort(), name).toEqual(["LICENSE", "README.md", "package.json"]);
  }
}, 30_000);
