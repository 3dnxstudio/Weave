import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "./helpers.js";

test("saving the program reloads the page, which keeps what was written in the app", async ({ page }) => {
  // Built by the first servers of the configuration, so not yet there when this file is loaded
  const { startDevServer } = await import("../packages/cli/dist/index.js");
  const folder = await mkdtemp(join(tmpdir(), "weave-reload-"));
  const file = join(folder, "app.wv");
  const save = (title: string) =>
    writeFile(
      file,
      `app "Reload" room "r"
shared notes = []
local draft = ""
view {
  title("${title}")
  input(bind: draft, placeholder: "Note", on enter: notes.push({ text: draft }))
  for note in notes { card { text(note.text) } }
}`
    );
  await save("First");
  const server = await startDevServer(file, { port: 0, host: "127.0.0.1" });
  const title = page.locator(".wv-title");
  const note = page.locator(".wv-card", { hasText: "Keep me" });
  try {
    await page.goto(server.localUrl);
    await expect(title).toHaveText("First");
    await page.getByPlaceholder("Note").fill("Keep me");
    await page.keyboard.press("Enter");
    await expect(note).toBeVisible();

    await save("Second"); // at once: the note may not even be stored yet
    await expect(title).toHaveText("Second");
    await expect(note).toBeVisible();

    await writeFile(file, "view { title( }");
    await expect(page.getByText("Weave Compile Error")).toBeVisible();
    await save("Third");
    await expect(title).toHaveText("Third");
    await expect(note).toBeVisible();
  } finally {
    await page.close();
    await server.close();
    await rm(folder, { recursive: true, force: true });
  }
});
