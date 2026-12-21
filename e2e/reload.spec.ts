import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./helpers.js";

/** Opens a program served by `weave dev`. `steps` can then save another version of it. */
async function develop(page: Page, program: string, steps: (save: (program: string) => Promise<void>) => Promise<void>): Promise<void> {
  // Built by the first servers of the configuration, so not yet there when this file is loaded
  const { startDevServer } = await import("../packages/cli/dist/index.js");
  const folder = await mkdtemp(join(tmpdir(), "weave-reload-"));
  const file = join(folder, "app.wv");
  await writeFile(file, program);
  const server = await startDevServer(file, { port: 0, host: "127.0.0.1" });
  try {
    await page.goto(server.localUrl);
    await steps((next) => writeFile(file, next));
  } finally {
    await page.close();
    await server.close();
    await rm(folder, { recursive: true, force: true });
  }
}

test("saving the program reloads the page, which keeps what was written in the app", async ({ page }) => {
  const program = (title: string): string => `app "Reload" room "r"
shared notes = []
local draft = ""
view {
  title("${title}")
  input(bind: draft, placeholder: "Note", on enter: notes.push({ text: draft }))
  for note in notes { card { text(note.text) } }
}`;
  const title = page.locator(".wv-title");
  const note = page.locator(".wv-card", { hasText: "Keep me" });
  await develop(page, program("First"), async (save) => {
    await expect(title).toHaveText("First");
    await page.getByPlaceholder("Note").fill("Keep me");
    await page.keyboard.press("Enter");
    await expect(note).toBeVisible();

    await save(program("Second")); // at once: the note may not even be stored yet
    await expect(title).toHaveText("Second");
    await expect(note).toBeVisible();

    await save("view { title( }");
    await expect(page.getByText("Weave Compile Error")).toBeVisible();
    await save(program("Third"));
    await expect(title).toHaveText("Third");
    await expect(note).toBeVisible();
  });
});

test("a program renamed, then renamed back, finds what it had saved", async ({ page }) => {
  const program = (title: string, list: string, vote: string): string => `app "Rename" room "r"
shared votes = 0
shared ${list} = []
view {
  title("${title}")
  button("Vote", on click: ${vote})
  button("Add", on click: ${list}.push({ text: "Keep me" }))
  badge("\${votes} votes")
  for item in ${list} { card { text(item.text) } }
}`;
  const [title, votes, cards] = [page.locator(".wv-title"), page.locator(".wv-badge"), page.locator(".wv-card")];
  const press = (name: string): Promise<void> => page.getByRole("button", { name }).click();
  await develop(page, program("Before", "notes", "votes += 1"), async (save) => {
    await expect(title).toHaveText("Before");
    await press("Add");
    await press("Vote");
    await press("Vote");
    await expect(votes).toHaveText("2 votes");

    await save(program("Renamed", "ideas", "votes = votes + 1"));
    await expect(title).toHaveText("Renamed");
    await expect(votes).toHaveText("2 votes");
    await expect(cards).toHaveCount(0);
    await press("Vote");
    await expect(votes).toHaveText("3 votes");

    await save(program("Back", "notes", "votes += 1"));
    await expect(title).toHaveText("Back");
    await expect(cards).toHaveText(["Keep me"]);
    await expect(votes).toHaveText("3 votes");
    await press("Vote");
    await expect(votes).toHaveText("4 votes");
  });
});

test("adding @text to a program keeps what its rooms already hold", async ({ page }) => {
  const program = (title: string, annotation = ""): string => `app "Upgrade" room "r"
shared plan${annotation} = "Plan"
shared notes = [{ body${annotation}: "Welcome" }]
view {
  title("${title}")
  textarea(bind: plan)
  for note in notes { input(bind: note.body) }
  button("Add", on click: notes.push({ body: "New" }))
}`;
  const title = page.locator(".wv-title");
  const [plan, notes] = [page.locator("textarea"), page.locator("input")];
  const expectNotes = async (...values: string[]): Promise<void> => {
    await expect(notes).toHaveCount(values.length);
    for (const [i, value] of values.entries()) await expect(notes.nth(i)).toHaveValue(value);
  };
  await develop(page, program("Before"), async (save) => {
    await expect(title).toHaveText("Before");
    await plan.fill("Plan for Friday");
    await page.getByRole("button", { name: "Add" }).click();
    await notes.nth(1).fill("Buy bread");

    await save(program("After", " @text"));
    await expect(title).toHaveText("After");
    await expect(plan).toHaveValue("Plan for Friday");
    await expectNotes("Welcome", "Buy bread");

    await notes.nth(1).click();
    await page.keyboard.press("End");
    await page.keyboard.type(", and milk");
    await save(program("Later", " @text"));
    await expect(title).toHaveText("Later");
    await expect(plan).toHaveValue("Plan for Friday");
    await expectNotes("Welcome", "Buy bread, and milk");
  });
});
