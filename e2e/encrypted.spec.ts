import { randomBytes, randomUUID } from "node:crypto";
import { networkInterfaces } from "node:os";
import type { Browser, Page } from "@playwright/test";
import { expect, savedRooms, test } from "./helpers.js";
import { DEV_URL, ENCRYPTED_URL } from "./playwright.config.js";

const newKey = (): string => randomBytes(32).toString("base64url");

/** Opens a page in its own browser profile, and records everything it exchanges with the relay. */
async function open(browser: Browser, url: string): Promise<{ page: Page; traffic: string[] }> {
  const page = await (await browser.newContext()).newPage();
  const traffic: string[] = [];
  page.on("websocket", (socket) => {
    // Where the dev server tells the version of the program. The page must never send anything there
    if (socket.url().endsWith("/__weave_ws?reload")) {
      socket.on("framesent", ({ payload }) => traffic.push(`sent to the dev server: ${payload}`));
      return;
    }
    traffic.push(socket.url());
    for (const event of ["framesent", "framereceived"] as const) {
      socket.on(event as "framesent", ({ payload }) => traffic.push(String(payload)));
    }
  });
  await page.goto(url);
  return { page, traffic };
}

async function addIdea(page: Page, text: string): Promise<void> {
  await page.getByPlaceholder("Share an idea...").fill(text);
  await page.keyboard.press("Enter");
}

test("the relay reads nothing, and another key opens another room", async ({ browser }) => {
  const key = newKey();
  const alice = await open(browser, `${ENCRYPTED_URL}/#key=${key}`);
  const bob = await open(browser, `${ENCRYPTED_URL}/#key=${key}`);
  const eve = await open(browser, `${ENCRYPTED_URL}/#key=${newKey()}`);

  await addIdea(alice.page, "Surprise party");
  await expect(bob.page.getByText("Surprise party")).toBeVisible();
  await bob.page.getByRole("button", { name: "▲ 0" }).click();
  await expect(alice.page.getByRole("button", { name: "▲ 1" })).toBeVisible();
  await expect(eve.page.getByText("● Online (1)")).toBeVisible();
  await expect(eve.page.getByText("Surprise party")).toHaveCount(0);

  for (const { traffic } of [alice, bob]) {
    const seen = traffic.join("\n");
    expect(seen).toContain("ENCRYPTED");
    for (const hidden of ["Surprise", "DELTA", "SYNC", '"PRESENCE"', "brainstorm", key]) expect(seen).not.toContain(hidden);
  }
  for (const { page } of [alice, bob, eve]) await page.context().close();
});

test("a link without a key gets a new one, and sharing the address is enough to join", async ({ browser }) => {
  const alice = await open(browser, ENCRYPTED_URL);
  await addIdea(alice.page, "From the first link");
  await expect(alice.page).toHaveURL(/#key=[\w-]{43}$/);
  const bob = await open(browser, alice.page.url());
  await expect(bob.page.getByText("From the first link")).toBeVisible();
  for (const { page } of [alice, bob]) await page.context().close();
});

test("a damaged key stops everything instead of going on in clear", async ({ browser }) => {
  for (const url of [`${ENCRYPTED_URL}/#key=${newKey().slice(3)}`, `${DEV_URL}/#key=oops`]) {
    const { page, traffic } = await open(browser, url);
    await expect(page.getByText("The key of this link is not valid.")).toBeVisible();
    await expect(page.locator(".wv-app")).toHaveCount(0);
    expect(traffic).toEqual([]);
    await page.context().close();
  }
});

test("rooms of the same name with other keys do not share what they saved", async ({ page }) => {
  const key = newKey();
  await page.goto(`${ENCRYPTED_URL}/#key=${key}`);
  await addIdea(page, "Only for this key");
  await expect.poll(() => page.evaluate(savedRooms)).toContain("Only for this key");
  await page.reload();
  await expect(page.getByText("Only for this key")).toBeVisible();

  await page.goto(`${ENCRYPTED_URL}/#key=${newKey()}`); // only the fragment changes
  await expect(page.getByText("Only for this key")).toHaveCount(0);
  await expect(page.getByText("● Online (1)")).toBeVisible();
  await page.goto(`${ENCRYPTED_URL}/#key=${key}`);
  await expect(page.getByText("Only for this key")).toBeVisible();
});

test("a key in the link encrypts an app that does not ask for it", async ({ browser }) => {
  const { page, traffic } = await open(browser, `${DEV_URL}/?room=${randomUUID()}#key=${newKey()}`);
  await page.getByPlaceholder("Add a task...").fill("Hidden");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Hidden")).toBeVisible();
  await expect.poll(() => traffic.length).toBeGreaterThan(3);
  expect(traffic.slice(1).every((frame) => frame.includes('"ENCRYPTED"'))).toBe(true);
  await page.context().close();
});

test("a page without HTTPS says why it cannot open an encrypted room", async ({ browser }) => {
  const address = Object.values(networkInterfaces())
    .flat()
    .find((net) => net?.family === "IPv4" && !net.internal)?.address;
  test.skip(!address, "this machine has no network address");
  const { page, traffic } = await open(browser, `http://${address}:${new URL(ENCRYPTED_URL).port}/#key=${newKey()}`);
  await expect(page.getByText("only allow on HTTPS pages and on localhost")).toBeVisible();
  expect(traffic).toEqual([]);
  await page.context().close();
});
