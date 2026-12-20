import type { Locator, Page } from "@playwright/test";
import { client, drag, expect, openExample, pointIn, scrollToClients, test, type Point } from "./helpers.js";

type App = ReturnType<typeof client>["app"];
const IDEA = "Someone has an idea";
const viewport = (app: App): Locator => app.locator(".wv-viewport");
const shape = (app: App, text: string): Locator => app.locator(".wv-rect, .wv-ellipse").filter({ hasText: text });
const ellipse = (app: App): Locator => app.locator(".wv-ellipse");
const lassoOf = (app: App): Locator => app.locator('.wv-rect[style*="opacity: 0.18"]');
/** The frame of someone else, and the one with handles. */
const frameOf = (app: App, name: string): Locator => app.locator(".wv-frame", { hasText: name });
const handle = (app: App, side: string): Locator => app.locator(`.wv-handle.is-${side}`);
const pause = (page: Page, ms: number): Promise<void> => page.evaluate((time) => new Promise((resolve) => setTimeout(resolve, time)), ms);

/** Where something is on the board, whatever the view. */
async function place(target: Locator): Promise<{ x: number; y: number; w: number; h: number }> {
  return target.evaluate((el) => {
    const [x, y] = el.style.translate.split(" ").map(parseFloat);
    return { x: x ?? 0, y: y ?? 0, w: parseFloat(el.style.width), h: parseFloat(el.style.height) };
  });
}
async function expectPlace(target: Locator, expected: Partial<Awaited<ReturnType<typeof place>>>): Promise<void> {
  await expect(async () => {
    const actual = await place(target);
    for (const [side, value] of Object.entries(expected)) expect(Math.abs(actual[side as "x"] - value), side).toBeLessThan(1);
  }).toPass();
}

/** Point of the screen showing this one of the board, before the view has moved. */
async function at(app: App, x: number, y: number): Promise<Point> {
  const center = await pointIn(viewport(app));
  return { x: center.x + x, y: center.y + y - 25 };
}

async function openBoard(page: Page): Promise<{ alice: App; bob: App }> {
  await openExample(page, "WeaveBoard");
  const [alice, bob] = [client(page, "Alice").app, client(page, "Bob").app];
  for (const app of [alice, bob]) await expect(ellipse(app)).toBeVisible();
  return { alice, bob };
}

test.describe("with the mouse", () => {
  test.use({ viewport: { width: 1900, height: 1000 } });

  test("a lasso selects what it touches, which moves and is undone together", async ({ page }) => {
    const { alice, bob } = await openBoard(page);
    await drag(page, await at(alice, -180, -150), await at(alice, 60, -40), async () => {
      await expect(alice.getByText("2 selected")).toBeVisible();
      await expect(lassoOf(bob)).toBeVisible();
      await expect(frameOf(bob, "Alice")).toBeVisible();
      // It is over this shape, which still reacts to the pointer of the others
      const reacts = await shape(bob, IDEA).evaluate((el) => {
        const { left, top, width, height } = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
      });
      expect(reacts).toBe(true);
    });
    await expect(lassoOf(alice)).toHaveCount(0);
    await expect(lassoOf(bob)).toHaveCount(0);
    await expectPlace(frameOf(bob, "Alice"), { x: -165, y: -140, w: 335, h: 96 });

    // From any of them, with a pause: a drag is a single step, however long it lasts
    const from = await pointIn(ellipse(alice));
    await drag(page, from, { x: from.x + 20, y: from.y + 30 }, async () => {
      await pause(page, 700);
      await page.mouse.move(from.x + 30, from.y + 60, { steps: 4 });
      await pause(page, 50);
      await page.mouse.move(from.x + 20, from.y + 30, { steps: 4 });
    });
    for (const app of [alice, bob]) {
      await expectPlace(shape(app, IDEA), { x: -145, y: -100 });
      await expectPlace(ellipse(app), { x: 45, y: -110 });
      await expectPlace(app.locator(".wv-arrow").first(), { x: -10, y: -62 }); // attached to the first one
    }
    await expect(alice.getByText("2 selected")).toBeVisible(); // a drag is not a click

    await alice.getByTitle("Undo").click();
    for (const app of [alice, bob]) {
      await expectPlace(shape(app, IDEA), { x: -165, y: -130 });
      await expectPlace(ellipse(app), { x: 25, y: -140 });
    }
  });

  test("Shift adds to the selection or takes out, and a click elsewhere empties it", async ({ page }) => {
    const { alice, bob } = await openBoard(page);
    const remove = alice.getByTitle("Delete");
    await shape(alice, IDEA).click();
    await ellipse(alice).click({ modifiers: ["Shift"] });
    await shape(alice, "Even offline").click({ modifiers: ["Shift"] });
    await expect(alice.getByText("3 selected")).toBeVisible();
    await ellipse(alice).click({ modifiers: ["Shift"] });
    await expect(alice.getByText("2 selected")).toBeVisible();
    await expect(remove).toBeVisible();

    const arrows = await bob.locator(".wv-arrow").count();
    await alice.getByRole("button", { name: "Connect" }).click();
    await expect(bob.locator(".wv-arrow")).toHaveCount(arrows + 1);
    await expect(frameOf(bob, "Alice")).toBeVisible();
    const empty = await at(alice, 200, -150);
    await page.mouse.click(empty.x, empty.y);
    await expect(remove).toHaveCount(0);
    await expect(frameOf(bob, "Alice")).toBeHidden();
  });

  test("a shape resized by one and painted by another, offline, keeps both", async ({ page }) => {
    const { alice, bob } = await openBoard(page);
    await ellipse(alice).click();
    const center = await pointIn(ellipse(alice));
    await page.mouse.move(center.x, center.y);
    for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -120);
    const zoom = parseFloat(await viewport(alice).evaluate((el) => el.style.getPropertyValue("--wv-zoom")));
    expect(zoom).toBeGreaterThan(1.5);
    const corner = handle(alice, "se");
    expect((await corner.boundingBox())!.width).toBeCloseTo(10, 0); // whatever the zoom

    await client(page, "Bob").network.click();
    await ellipse(bob).click();
    await bob.getByTitle("Use pink").click();
    const from = await pointIn(corner);
    await drag(page, from, { x: from.x + 30, y: from.y - 20 });
    const held = await pointIn(corner);
    expect(Math.hypot(held.x - from.x - 30, held.y - from.y + 20)).toBeLessThan(2);

    await client(page, "Bob").network.click();
    for (const app of [alice, bob]) {
      await expectPlace(ellipse(app), { x: 25, y: -140, w: 145 + 30 / zoom, h: 96 - 20 / zoom });
      await expect(ellipse(app)).toHaveCSS("background-color", "rgb(255, 158, 181)");
    }
  });

  test("many shapes are resized in proportion, moved as one update, and undone at once", async ({ page }) => {
    const { alice, bob } = await openBoard(page);
    for (let i = 0; i < 12; i++) await alice.getByTitle("Add a rectangle").click();
    await drag(page, await at(alice, -190, -155), await at(alice, 190, 100));
    await expect(alice.getByText("16 selected")).toBeVisible();
    const frame = alice.locator(".wv-frame:has(.wv-handle)");
    const before = await place(frame);
    const boxes = (app: App) => app.locator(".wv-rect, .wv-ellipse").evaluateAll((all) => all.map((el) => `${el.style.translate} ${el.style.width} ${el.style.height}`));
    await expect(lassoOf(bob)).toHaveCount(0); // It is a shape too, and goes away a little later for him
    const start = await boxes(bob);

    const sent = page.locator("#pkt-count");
    const count = async () => Number(await sent.textContent());
    /** Presses at `from` and moves once: what it changes must reach the others as a single update. */
    const dragOnce = async (from: Point, to: Point, check: () => Promise<void>) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      const already = await count();
      await page.mouse.move(to.x, to.y);
      await check();
      expect(await count()).toBe(already + 1);
      await page.mouse.up();
    };

    const edge = await pointIn(handle(alice, "e"), 0.5, 0.3);
    await dragOnce(edge, { x: edge.x - before.w / 2, y: edge.y + 40 }, () => expectPlace(ellipse(bob), { w: 145 / 2, h: 96 }));
    await expectPlace(frame, { x: before.x, y: before.y, w: before.w / 2, h: before.h });
    await alice.getByTitle("Undo").click();
    await expect.poll(() => boxes(bob)).toEqual(start);

    const from = await pointIn(ellipse(alice), 0.8, 0.3);
    await dragOnce(from, { x: from.x + 25, y: from.y + 10 }, () => expectPlace(ellipse(bob), { x: 50, y: -130 }));
    await alice.getByTitle("Undo").click();
    await expect.poll(() => boxes(bob)).toEqual(start);
  });

  test("a shape deleted by someone else leaves the selection, even while it is resized", async ({ page }) => {
    const { alice, bob } = await openBoard(page);
    await shape(alice, IDEA).click();
    await ellipse(alice).click({ modifiers: ["Shift"] });
    const corner = await pointIn(handle(alice, "se"));
    await drag(page, corner, { x: corner.x + 20, y: corner.y + 20 }, async () => {
      await ellipse(bob).evaluate((el) => (el as HTMLElement).click());
      await bob.getByTitle("Delete").evaluate((el) => (el as HTMLElement).click());
      await expect(ellipse(alice)).toHaveCount(0);
      await page.mouse.move(corner.x + 60, corner.y + 10, { steps: 3 });
    });
    await expect(ellipse(alice)).toHaveCount(0);
    await expect(shape(alice, IDEA)).toBeVisible();
    await expect(alice.getByPlaceholder("Text")).toHaveValue(IDEA); // the only one left
  });
});

test.describe("with a finger", () => {
  test.use({ viewport: { width: 420, height: 900 }, hasTouch: true });

  test("a long press draws a lasso, and a corner can be held", async ({ page }) => {
    const { alice, bob } = await openBoard(page);
    await scrollToClients(page);
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", ...points: Point[]) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((point, id) => ({ ...point, id })) });
    const slide = async (from: Point, to: Point, hold = 0) => {
      await touch("touchStart", from);
      await pause(page, hold);
      for (let i = 1; i <= 6; i++) await touch("touchMove", { x: from.x + ((to.x - from.x) * i) / 6, y: from.y + ((to.y - from.y) * i) / 6 });
      await touch("touchEnd");
    };
    // On the board, between the two shapes at the top
    await slide(await at(alice, 5, -40), await at(alice, 60, -80), 500);
    const corner = handle(alice, "sw");
    await expect(corner).toBeVisible();
    await expect(frameOf(bob, "Alice")).toBeVisible();
    await expectPlace(ellipse(alice), { x: 25, y: -140, w: 145, h: 96 });

    const from = await pointIn(corner);
    await slide({ x: from.x - 8, y: from.y + 8 }, { x: from.x + 22, y: from.y + 28 }); // beside it: a finger is not precise
    await expectPlace(ellipse(bob), { x: 55, y: -140, w: 115, h: 116 });
  });
});
