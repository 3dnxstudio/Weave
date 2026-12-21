import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { buildFile, checkFile, startDevServer } from "../src/index.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
let folder: string;
const program = (view: string, state = ""): string => {
  const file = join(folder, "app", "app.wv");
  writeFileSync(file, `${state}\nview { ${view} }`);
  return file;
};

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "weave-images-"));
  mkdirSync(join(folder, "app", "cards"), { recursive: true });
  writeFileSync(join(folder, "app", "cat.png"), PNG);
  writeFileSync(join(folder, "app", "cards", "king.svg"), "<svg/>");
  writeFileSync(join(folder, "app", "huge.png"), Buffer.alloc(6 * 1024 * 1024));
  writeFileSync(join(folder, "secret.png"), PNG);
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

it("puts the images of the program in the page", async () => {
  const outFile = join(folder, "out.html");
  const file = program('image("cat.png") for c in cards { image(c.picture) }', 'local cards = [{ picture: "cards/king.svg" }, { picture: "later.png" }]');
  const { ok, output } = await buildFile(file, { outFile });
  expect(output).toMatch(/^✓/);
  expect(ok).toBe(true);
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(outFile, "utf8");
  expect(html).toContain(`data:image/png;base64,${PNG.toString("base64")}`);
  expect(html).toContain(`data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`);
});

it("says which one is missing, and where", () => {
  const { ok, output } = checkFile(program('text("a")\n  image("dog.png")'));
  expect(ok).toBe(false);
  expect(output).toContain("E012");
  expect(output).toContain("The image 'dog.png' was not found.");
  expect(output).toContain("app.wv:3:9");
  expect(checkFile(program('image("huge.png")')).output).toContain("too large: 6.0 MB");
  expect(checkFile(program('image("../secret.png")')).output).toContain("is not an image next to the program");
  if (process.platform === "win32") expect(checkFile(program('image("Cat.png")')).output).toContain("is called 'cat.png'");
});

it("reloads the page when an image changes, even in another folder", async () => {
  const onReload = vi.fn();
  const file = program('image("cards/king.svg")');
  const server = await startDevServer(file, { port: 0, host: "127.0.0.1", onReload });
  try {
    expect(await (await fetch(server.localUrl)).text()).toContain(Buffer.from("<svg/>").toString("base64"));
    writeFileSync(join(folder, "app", "cards", "king.svg"), "<svg>new</svg>");
    await vi.waitFor(() => expect(onReload).toHaveBeenCalledTimes(1), 3000);
    expect(await (await fetch(server.localUrl)).text()).toContain(Buffer.from("<svg>new</svg>").toString("base64"));
  } finally {
    await server.close();
  }
});
