import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "./helpers.js";

const PROGRAM = `app "Storage" room "r"
shared votes = 0
shared notes = []
view {
  badge("\${votes} votes")
  button("Vote", on click: votes += 1)
  button("Note", on click: notes.push({ text: me.name }))
  button("Clear", on click: { for note in notes { notes.remove(note) } })
  for note in notes { card { text(note.text) } }
}`;

/** Gives the address of the program, built for a relay that says nothing: pages can only count on what is saved. */
async function build(context: BrowserContext, relayUrl = "ws://relay.test/"): Promise<string> {
  const { bundleWeaveToHtml } = await import("../packages/cli/dist/index.js");
  const { html } = await bundleWeaveToHtml(PROGRAM, { relayUrl });
  await context.routeWebSocket("ws://relay.test/**", () => {});
  await context.route("http://app.test/**", (route) => route.fulfill({ contentType: "text/html", body: html }));
  return "http://app.test/";
}

const press = (page: Page, name: string): Promise<void> => page.getByRole("button", { name, exact: true }).click();

test("a change is still there when the page is reloaded right after", async ({ page, context }) => {
  await page.goto(await build(context));
  for (let votes = 1; votes <= 5; votes++) {
    await page.evaluate(() => {
      document.querySelector<HTMLElement>(".wv-button")!.click();
      location.reload();
    });
    await expect(page.locator(".wv-badge")).toHaveText(`${votes} votes`);
  }
});

test("a page closed while changes keep coming keeps nearly all of them", async ({ page, context }) => {
  const url = await build(context);
  await page.goto(url);
  await expect(page.locator(".wv-badge")).toHaveText("0 votes");
  await page.evaluate(async () => {
    for (let i = 0; i < 40; i++) {
      document.querySelector<HTMLElement>(".wv-button")!.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  });
  await page.close();
  const next = await context.newPage();
  await next.goto(url);
  await expect(next.locator(".wv-badge")).toHaveText("40 votes");
});

test("a name chosen once stays, for the next page and for the other tabs", async ({ context }) => {
  const { bundleWeaveToHtml } = await import("../packages/cli/dist/index.js");
  const { html } = await bundleWeaveToHtml('app "Name" room "r"\nview { input(bind: me.name) text(me.user) for p in peers { badge(p.name) } }');
  await context.route("http://app.test/**", (route) => route.fulfill({ contentType: "text/html", body: html }));
  const [a, b] = [await context.newPage(), await context.newPage()];
  for (const page of [a, b]) await page.goto("http://app.test/");
  await expect(a.locator("input")).toHaveValue(/^Peer \w{4}$/);
  const user = await a.locator(".wv-text").innerText();
  await a.locator("input").fill("Ana");
  await expect(b.locator("input")).toHaveValue("Ana");
  await expect(b.locator(".wv-badge")).toHaveText("Ana");
  await a.reload();
  await expect(a.locator("input")).toHaveValue("Ana");
  await expect(a.locator(".wv-text")).toHaveText(user);
  await expect(b.locator(".wv-text")).toHaveText(user);
});

test.describe("without any relay to connect to", () => {
  test.use({ expectedErrors: /WebSocket connection to/ });

  test("two tabs go on together", async ({ context }) => {
    const url = await build(context, "ws://127.0.0.1:9/");
    const [a, b] = [await context.newPage(), await context.newPage()];
    await a.goto(`${url}?name=Ana`);
    await press(a, "Vote");
    await b.goto(`${url}?name=Bob`);
    await expect(b.locator(".wv-badge")).toHaveText("1 votes");
    await press(b, "Note");
    await expect(a.locator(".wv-text")).toHaveText(["Bob"]);
  });
});

test("two tabs that cannot reach each other do not erase what the other has saved", async ({ context }) => {
  const url = await build(context);
  await context.addInitScript(() => Reflect.deleteProperty(globalThis, "BroadcastChannel"));
  const [a, b] = [await context.newPage(), await context.newPage()];
  await a.goto(`${url}?name=Ana`);
  await b.goto(`${url}?name=Bob`);
  await press(a, "Note");
  await press(b, "Note");
  await press(a, "Vote");
  await press(b, "Vote");
  await a.close();

  // One of them is still open when the next page takes over what is saved
  const c = await context.newPage();
  await c.goto(url);
  await expect(c.locator(".wv-badge")).toHaveText("2 votes");
  await expect(c.locator(".wv-text", { hasText: "Ana" })).toBeVisible();
  await expect(c.locator(".wv-text", { hasText: "Bob" })).toBeVisible();
  await press(b, "Vote");
  await press(c, "Clear");
  await b.close();
  await c.reload();
  await expect(c.locator(".wv-badge")).toHaveText("3 votes");
  await expect(c.locator(".wv-card")).toHaveCount(0);
});
