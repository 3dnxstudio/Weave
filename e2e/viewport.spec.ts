import type { Locator, Page } from "@playwright/test";
import { client, drag, expect, openExample, openProgram, pointIn, scrollToClients, test, type Point } from "./helpers.js";

type App = ReturnType<typeof client>["app"];
const viewport = (app: App): Locator => app.locator(".wv-viewport");
const ellipse = (app: App): Locator => app.locator(".wv-ellipse");
/** Where a shape is on the board, whatever the view. */
const place = (shape: Locator): Promise<string> => shape.evaluate((el) => `${el.style.translate} ${el.style.width}`);
const width = async (target: Locator): Promise<number> => (await target.boundingBox())!.width;

/** Waits until `actual` is there: the page may still have moves of the mouse to handle. */
async function near(actual: () => Promise<Point>, expected: Point, within = 1.5): Promise<void> {
  await expect(async () => {
    const { x, y } = await actual();
    expect(Math.hypot(x - expected.x, y - expected.y), `(${x}, ${y}) instead of (${expected.x}, ${expected.y})`).toBeLessThan(within);
  }).toPass({ timeout: 5000 });
}

/** A place of the board without any shape around it. */
async function emptySpot(app: App): Promise<Point> {
  const spot = await viewport(app).evaluate((el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    const isFree = (x: number, y: number) =>
      [-14, 0, 14].every((dx) => [-14, 0, 14].every((dy) => document.elementFromPoint(x + dx, y + dy) === el));
    for (let y = 20; y < height - 20; y += 10) {
      for (let x = width - 20; x > 20; x -= 10) if (isFree(left + x, top + y)) return { x: x / width, y: y / height };
    }
    throw new Error("No empty place on the board");
  });
  return pointIn(viewport(app), spot.x, spot.y);
}

async function openBoard(page: Page): Promise<{ alice: App; bob: App }> {
  await openExample(page, "WeaveBoard");
  const [alice, bob] = [client(page, "Alice").app, client(page, "Bob").app];
  await expect(ellipse(alice)).toBeVisible();
  await expect(ellipse(bob)).toBeVisible();
  return { alice, bob };
}

test.describe("with the mouse", () => {
  test.use({ viewport: { width: 1900, height: 1000 } });

  test("the wheel zooms on what is under the pointer", async ({ page }) => {
    const { alice, bob } = await openBoard(page);
    const before = await width(ellipse(alice));
    const spot = await pointIn(ellipse(alice), 0.2, 0.6);
    await page.mouse.move(spot.x, spot.y);
    for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -120);
    await expect.poll(() => width(ellipse(alice))).toBeGreaterThan(before * 2);
    await near(() => pointIn(ellipse(alice), 0.2, 0.6), spot);
    expect(await width(ellipse(bob))).toBeCloseTo(before, 0); // each one has their own view

    for (let i = 0; i < 40; i++) await page.mouse.wheel(0, 120);
    await expect(alice.getByTitle("Back to the start")).toHaveText("10%"); // no further
    await near(() => pointIn(ellipse(alice), 0.2, 0.6), spot);
    await alice.getByTitle("Back to the start").click();
    await expect.poll(() => width(ellipse(alice))).toBeCloseTo(before, 0);
  });

  test("without a lasso, the background moves the board, which is not a click on it", async ({ page }) => {
    await openProgram(page, `app "Pan" room "r"
local clicks = 0
view {
  text("Clicks: \${clicks}")
  viewport(on click: clicks += 1) { rect(x: 0, y: 0, w: 60, h: 40) }
}`);
    const { app } = client(page, "Alice");
    const start = await pointIn(app.locator(".wv-rect"));
    const from = await emptySpot(app);
    await drag(page, from, { x: from.x - 70, y: from.y + 50 });
    await near(() => pointIn(app.locator(".wv-rect")), { x: start.x - 70, y: start.y + 50 });
    await page.mouse.click(from.x, from.y);
    await expect(app.getByText("Clicks: 1")).toBeVisible();
    await near(() => pointIn(app.locator(".wv-rect")), { x: start.x - 70, y: start.y + 50 }); // it stays there when something changes
  });

  test("the board moves with the middle button, the space bar or a trackpad", async ({ page }) => {
    const { alice } = await openBoard(page);
    const shape = ellipse(alice);
    const placed = await place(shape);
    await shape.click();
    const selected = alice.getByTitle("Delete");
    await expect(selected).toBeVisible();

    const moves = async (act: (from: Point) => Promise<void>, from: Point): Promise<void> => {
      const start = await pointIn(shape);
      await act(from);
      await near(() => pointIn(shape), { x: start.x - 40, y: start.y + 30 });
    };
    const by = (from: Point): Point => ({ x: from.x - 40, y: from.y + 30 });
    await moves(async (from) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down({ button: "middle" });
      await page.mouse.move(by(from).x, by(from).y, { steps: 5 });
      await page.mouse.up({ button: "middle" });
    }, await pointIn(shape));

    await page.mouse.move((await pointIn(shape)).x, (await pointIn(shape)).y);
    await page.keyboard.down("Space");
    await moves((from) => drag(page, from, by(from)), await pointIn(shape));
    await page.keyboard.up("Space");

    await moves(async () => {
      for (let i = 0; i < 10; i++) await page.mouse.wheel(4, -3);
    }, await pointIn(shape));

    expect(await place(shape)).toBe(placed); // only the view has moved
    await expect(selected).toBeVisible();
    const empty = await emptySpot(alice);
    await page.mouse.click(empty.x, empty.y);
    await expect(selected).toHaveCount(0);
  });

  test("a shape dragged at any zoom follows the pointer, and lands at the same place for the others", async ({ page }) => {
    const { alice, bob } = await openBoard(page);
    const grabbed = await pointIn(ellipse(alice), 0.3, 0.6);
    await page.mouse.move(grabbed.x, grabbed.y);
    for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -120);
    const to = { x: grabbed.x + 70, y: grabbed.y - 90 };
    await drag(page, grabbed, to);
    await near(() => pointIn(ellipse(alice), 0.3, 0.6), to, 2);
    await expect.poll(() => place(ellipse(bob))).toBe(await place(ellipse(alice)));

    // To the left of the origin, and above: a board has no edge
    const start = await pointIn(ellipse(bob));
    await drag(page, start, await pointIn(viewport(bob), 0.15, 0.15));
    await expect.poll(async () => (await place(ellipse(alice))).match(/-\d/g)?.length).toBe(2);
  });

  test("the pointer of the others keeps its size, and shows the same place of the board", async ({ page }) => {
    const { alice, bob } = await openBoard(page);
    const spot = await pointIn(ellipse(alice), 0.5, 0.5);
    await page.mouse.move(spot.x, spot.y);
    for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -120);
    const target = await pointIn(ellipse(bob), 0.75, 0.5);
    await page.mouse.move(target.x, target.y);
    const cursor = alice.locator(".wv-cursor", { hasText: "Bob" });
    await expect(cursor).toBeVisible();
    const tip = cursor.locator(".wv-cursor-dot");
    const there = await pointIn(ellipse(alice), 0.75, 0.5);
    await near(() => pointIn(tip, 0, 0), there, 3); // rounded to a unit of the board
    expect(await width(tip)).toBeCloseTo(14, 0);
  });

  test("a shape can be added, selected, reordered and deleted, and a double-click adds a note", async ({ page }) => {
    const { alice, bob } = await openBoard(page);
    await alice.getByTitle("Add an arrow").click();
    await expect(bob.locator(".wv-arrow")).toHaveCount(3);

    await ellipse(alice).click();
    await alice.getByTitle("To front").click();
    await expect(bob.locator(".wv-world :is(.wv-shape, .wv-card)").last()).toHaveClass(/wv-ellipse/);
    await alice.getByTitle("Delete").click();
    await expect(ellipse(bob)).toHaveCount(0);
    await expect(bob.locator(".wv-arrow")).toHaveCount(1); // both arrows attached to it are gone too

    const empty = await emptySpot(alice);
    await page.mouse.dblclick(empty.x, empty.y);
    await expect(bob.locator(".wv-card")).toHaveCount(2);
    const note = await pointIn(alice.locator(".wv-card").last(), 0.5, 0);
    await near(async () => note, { x: empty.x, y: empty.y - 20 }, 2);
  });

  test("a thin line can be pointed at, and nothing is loaded by a color", async ({ page }) => {
    const requests: string[] = [];
    page.on("request", (request) => requests.push(request.url()));
    await openProgram(page, `app "Lines" room "r"
local hits = 0
local bad = "url(https://example.com/pixel.svg#a)"
view {
  text("Hits: \${hits}")
  viewport {
    line(x1: 0 - 100, y1: 0, x2: 100, y2: 0, thickness: 1, on click: hits += 1)
    rect(x: 0 - 50, y: 40, w: 0 - 60, h: 30, color: bad, border: bad, label: "Left")
    arrow(x1: 0, y1: 60, x2: 80, y2: 60, color: bad)
  }
}`);
    const { app } = client(page, "Alice");
    const middle = await pointIn(viewport(app));
    await page.mouse.click(middle.x + 20, middle.y + 5);
    await expect(app.getByText("Hits: 1")).toBeVisible();
    await page.mouse.click(middle.x + 20, middle.y + 12);
    await page.mouse.click(middle.x + 120, middle.y);
    await expect(app.getByText("Hits: 1")).toBeVisible();
    // Drawn towards the left, and without any camera of its own in the program
    await near(() => pointIn(app.locator(".wv-rect"), 0, 0), { x: middle.x - 110, y: middle.y + 40 });
    expect(requests.filter((url) => url.includes("example.com"))).toEqual([]);
  });
});

test.describe("with a finger", () => {
  test.use({ viewport: { width: 420, height: 900 }, hasTouch: true });

  test("two fingers zoom and move the board, one moves it or a shape", async ({ page }) => {
    const { alice } = await openBoard(page);
    await scrollToClients(page);
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", ...points: Point[]) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((point, id) => ({ ...point, id })) });
    const shape = ellipse(alice);
    const center = await pointIn(shape); // On a phone, there is often a shape under the fingers
    const at = (dx: number, dy: number): Point => ({ x: center.x + dx, y: center.y + dy });

    const before = { width: await width(shape), ...(await pointIn(shape)) };
    const placed = await place(shape);
    await touch("touchStart", at(-40, 0));
    await touch("touchStart", at(-40, 0), at(40, 0));
    for (let i = 1; i <= 8; i++) await touch("touchMove", at(-40 - i * 5, i * 2), at(40 + i * 5, i * 2));
    await touch("touchEnd");
    // Twice as large around the middle of the fingers, which went down by 16 pixels
    await expect.poll(() => width(shape)).toBeCloseTo(before.width * 2, -0.5);
    await near(() => pointIn(shape), at((before.x - center.x) * 2, (before.y - center.y) * 2 + 16), 3);

    expect(await place(shape)).toBe(placed);

    const start = await pointIn(shape);
    const empty = await emptySpot(alice);
    await touch("touchStart", empty);
    for (let i = 1; i <= 5; i++) await touch("touchMove", { x: empty.x + i * 6, y: empty.y + i * 4 });
    await touch("touchEnd");
    await near(() => pointIn(shape), { x: start.x + 30, y: start.y + 20 }, 2);
    expect(await place(shape)).toBe(placed);

    const held = await pointIn(shape, 0.5, 0.3);
    await touch("touchStart", held);
    for (let i = 1; i <= 5; i++) await touch("touchMove", { x: held.x - i * 6, y: held.y + i * 4 });
    await touch("touchEnd");
    await near(() => pointIn(shape, 0.5, 0.3), { x: held.x - 30, y: held.y + 20 }, 2);
    expect(await place(shape)).not.toBe(placed);
  });
});
