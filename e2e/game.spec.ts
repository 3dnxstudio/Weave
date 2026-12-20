import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { FrameLocator, Locator, Page } from "@playwright/test";
import { client, expect, openExample, openProgram, pointIn, test, type Point } from "./helpers.js";

type App = FrameLocator | Page;
const player = (app: App, name: string): Locator => app.locator(".wv-sprite", { hasText: `${name}:` });
const stars = (app: App): Locator => app.locator(".c-star");
const team = (app: App): Locator => app.locator(".wv-badge").nth(1);
const collected = async (app: App): Promise<number> => parseInt((await team(app).textContent())!, 10);
const center = async (target: Locator) => pointIn(target.locator("span").first());

/** Where a player stands once still: they glide for a moment to their first place. */
async function standing(target: Locator): Promise<Point> {
  let last: Point | undefined;
  await expect(async () => {
    const now = await center(target);
    const isStill = last !== undefined && now.x === last.x && now.y === last.y;
    last = now;
    expect(isStill).toBe(true);
  }).toPass({ intervals: [60] });
  return last!;
}

/** Sends a player to a point of their stage, given as fractions of its size, and waits until they are there. */
async function goTo(page: Page, app: App, fx: number, fy: number): Promise<void> {
  const to = await pointIn(app.locator(".wv-stage"), fx, fy);
  await expect(async () => {
    await page.mouse.move(to.x + 1, to.y);
    await page.mouse.move(to.x, to.y);
    const at = await center(player(app, "You"));
    expect(Math.hypot(at.x - to.x, at.y - to.y)).toBeLessThan(4);
  }).toPass();
}

/** Sends a player to a star still there, until they have one more. Players start anywhere, so any may be gone. */
async function catchStar(page: Page, app: App): Promise<void> {
  const before = await collected(app);
  await expect(async () => {
    const to = await center(stars(app).first());
    await page.mouse.move(to.x + 1, to.y);
    await page.mouse.move(to.x, to.y);
    await expect.poll(() => collected(app), { timeout: 1500 }).toBeGreaterThan(before);
  }).toPass();
}

test("a player goes to the pointer on a stage of any size, and the others see it", async ({ page }) => {
  await openExample(page, "StarTag");
  const [alice, bob] = [client(page, "Alice").app, client(page, "Bob").app];
  await expect(player(alice, "You")).toBeVisible();
  await goTo(page, alice, 0.5, 0.15);
  // Same place in Bob's app, on his own stage
  await expect(async () => {
    const [seen, expected] = [await center(player(bob, "Alice")), await pointIn(bob.locator(".wv-stage"), 0.5, 0.15)];
    expect(Math.hypot(seen.x - expected.x, seen.y - expected.y)).toBeLessThan(4);
  }).toPass();
  await catchStar(page, alice);
  await expect.poll(async () => (await collected(bob)) === (await collected(alice))).toBe(true);
  await expect(player(bob, "Alice")).not.toHaveText("Alice: 0");
});

test("the arrows and WASD move the player of the app in use only", async ({ page }) => {
  await openExample(page, "StarTag");
  const [alice, bob] = [client(page, "Alice").app, client(page, "Bob").app];
  await alice.getByText("Catch the stars").click(); // gives the focus, without a target on the stage
  const sides = async () => (await center(player(alice, "You"))).x - (await pointIn(alice.locator(".wv-stage"))).x;
  const bobBefore = await standing(player(bob, "You"));

  await page.keyboard.down("ArrowLeft");
  await expect.poll(sides).toBeLessThan(-120);
  await page.keyboard.up("ArrowLeft");
  await page.keyboard.down("d");
  await expect.poll(sides).toBeGreaterThan(120);
  await page.keyboard.up("d");
  const stopped = await standing(player(alice, "You"));
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)));
  expect(await center(player(alice, "You"))).toEqual(stopped);
  expect(await center(player(bob, "You"))).toEqual(bobBefore);
});

test("stars collected while cut off are all counted", async ({ page }) => {
  await openExample(page, "StarTag");
  const [alice, bob] = [client(page, "Alice"), client(page, "Bob")];
  await catchStar(page, alice.app);
  await expect.poll(async () => (await collected(bob.app)) === (await collected(alice.app))).toBe(true);
  const before = await collected(alice.app);
  expect(before).toBeGreaterThan(0);

  await alice.network.click();
  await catchStar(page, alice.app);
  await catchStar(page, bob.app);
  const [hers, his] = [(await collected(alice.app)) - before, (await collected(bob.app)) - before];
  expect(Math.min(hers, his)).toBeGreaterThan(0);
  await alice.network.click();
  for (const { app } of [alice, bob]) await expect.poll(() => collected(app)).toBeGreaterThanOrEqual(before + hers + his);
});

test("when the host closes its page, another player takes over", async ({ browser }) => {
  // Built by the first servers of the configuration, so not yet there when this file is loaded
  const { startDevServer } = await import("../packages/cli/dist/index.js");
  const server = await startDevServer("examples/startag.wv", { port: 0, host: "127.0.0.1" });
  const url = `${server.localUrl}/?room=${randomUUID()}&name=`;
  const pages = await Promise.all(["Alice", "Bob"].map(async (name) => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(url + name);
    return page;
  }));
  const isHost = (page: Page) => page.getByText("Host", { exact: true }).isVisible();
  const clock = async (page: Page) => parseInt((await page.locator(".wv-badge").first().textContent())!, 10);
  try {
    await expect.poll(async () => (await Promise.all(pages.map(isHost))).filter(Boolean).length).toBe(1);
    const index = (await isHost(pages[0]!)) ? 0 : 1;
    const [host, other] = [pages[index]!, pages[1 - index]!];
    await expect.poll(() => clock(other)).toBeLessThan(60);
    expect(await isHost(other)).toBe(false);
    await host.close();
    await expect.poll(() => isHost(other)).toBe(true);
    const left = await clock(other);
    await expect.poll(() => clock(other)).toBeLessThan(left);
  } finally {
    for (const page of pages) await page.context().close();
    await server.close();
  }
});

test("a new game can be started when the time is up", async ({ page }) => {
  const program = readFileSync("examples/startag.wv", "utf8").replace("timeLeft @lww = 60", "timeLeft @lww = 2");
  await openProgram(page, program);
  const [alice, bob] = [client(page, "Alice").app, client(page, "Bob").app];
  for (const app of [alice, bob]) await expect(app.getByText("Time!")).toBeVisible();
  await bob.getByRole("button", { name: "Play again" }).click();
  for (const app of [alice, bob]) {
    await expect(app.getByRole("button", { name: "Play again" })).toHaveCount(0);
    await expect(app.locator(".wv-badge").first()).toHaveText(/^(60|5\d) s$/);
  }
});

test("the rules changed by one player apply to everyone, while they play", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1500 });
  const program = readFileSync("examples/startag.wv", "utf8").replace("timeLeft @lww = 60", "timeLeft @lww = 8");
  await openProgram(page, program);
  const [alice, bob] = [client(page, "Alice").app, client(page, "Bob").app];
  for (const app of [alice, bob]) await app.getByRole("button", { name: "Rules" }).click();
  const sliders = bob.getByRole("slider");
  await sliders.nth(0).fill("500");
  await sliders.nth(1).fill("80");
  await sliders.nth(3).fill("30");
  for (const text of ["Speed: 500", "Reach: 80", "Next game: 30 s"]) await expect(alice.getByText(text)).toBeVisible();

  // The slider still has the focus: the arrows are for it, the letters for the player
  const left = async () => (await center(player(bob, "You"))).x - (await pointIn(bob.locator(".wv-stage"), 0)).x;
  await page.keyboard.down("a");
  await expect.poll(left).toBeLessThan(20);
  await page.keyboard.up("a");
  await page.keyboard.press("ArrowLeft");
  await expect(alice.getByText("Next game: 25 s")).toBeVisible();

  for (const app of [alice, bob]) await expect(app.getByText("Time!")).toBeVisible({ timeout: 15_000 });
  await alice.getByRole("button", { name: "Play again" }).click();
  await expect(bob.locator(".wv-badge").first()).toHaveText(/^2[345] s$/);
  await alice.getByRole("button", { name: "Back to the original rules" }).click();
  await expect(bob.getByText("Speed: 220")).toBeVisible();
});
