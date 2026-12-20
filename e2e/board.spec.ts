import type { CDPSession, Locator, Page } from "@playwright/test";
import { client, drag, expect, openExample, pointIn, test, type Client, type Point } from "./helpers.js";

const POSTER = "Draw the poster";
const ROOM = "Book the room";
const TRAILER = "Record the trailer";
const DATE = "Pick a date";

const card = ({ app }: Client, name: string): Locator => app.locator(".wv-draggable", { hasText: name });
const column = ({ app }: Client, index: number): Locator => app.locator(".wv-dropzone").nth(index);
const drawer = ({ app }: Client): Locator => app.locator(".wv-drawer");
/** Everything a drag adds to the page. */
const dragMarks = ({ app }: Client): Locator =>
  app.locator(".wv-drag-ghost, .wv-drop-line, .is-lifted, .is-drop-target");

/** Both clients must show these tasks, column by column. */
async function expectBoard(page: Page, columns: string[][]): Promise<void> {
  for (const name of ["Alice", "Bob"] as const) {
    for (const [index, tasks] of columns.entries()) {
      await expect(column(client(page, name), index).locator(".wv-draggable > .wv-text")).toHaveText(tasks);
    }
  }
}

async function openBoard(page: Page): Promise<{ alice: Client; bob: Client }> {
  await openExample(page, "Team Board");
  await expectBoard(page, [[POSTER, ROOM], [TRAILER], [DATE]]);
  return { alice: client(page, "Alice"), bob: client(page, "Bob") };
}

test.describe("with the mouse", () => {
  test.use({ viewport: { width: 1900, height: 1000 } });

  test("a card lands where the line shows, in any column", async ({ page }) => {
    const { alice } = await openBoard(page);

    const below = await pointIn(card(alice, TRAILER), 0.5, 0.97);
    await drag(page, await pointIn(card(alice, POSTER), 0.5, 0.1), below, async () => {
      await expect(alice.app.locator(".wv-drag-ghost")).toContainText(POSTER);
      await expect(alice.app.locator(".wv-drop-line")).toBeVisible();
      await expect(column(alice, 1)).toHaveClass(/is-drop-target/);
    });
    await expectBoard(page, [[ROOM], [TRAILER, POSTER], [DATE]]);
    await expect(dragMarks(alice)).toHaveCount(0);
    await expect(drawer(alice)).toHaveCount(0); // a drag is not a click

    await drag(page, await pointIn(card(alice, ROOM), 0.5, 0.1), await pointIn(card(alice, TRAILER), 0.5, 0.1));
    await expectBoard(page, [[], [ROOM, TRAILER, POSTER], [DATE]]);
    await drag(page, await pointIn(card(alice, POSTER), 0.5, 0.1), await pointIn(card(alice, TRAILER), 0.5, 0.1));
    await expectBoard(page, [[], [ROOM, POSTER, TRAILER], [DATE]]);
    await drag(page, await pointIn(card(alice, POSTER), 0.5, 0.1), await pointIn(column(alice, 0), 0.5, 0.6));
    await expectBoard(page, [[POSTER], [ROOM, TRAILER], [DATE]]);
  });

  test("a card moved while someone offline edits it keeps both", async ({ page }) => {
    const { alice, bob } = await openBoard(page);
    await card(bob, POSTER).getByText(POSTER).click();
    await bob.network.click();
    await drawer(bob).locator("input.wv-input").fill("Print the poster");
    await drawer(bob).locator("textarea").fill("A3, matte");
    await drawer(bob).locator("select").selectOption("High");
    await drawer(bob).getByRole("button", { name: /^▲/ }).click();
    await card(alice, POSTER).getByRole("button", { name: /^▲/ }).click();
    const votes = Number((await card(alice, POSTER).getByRole("button", { name: /^▲/ }).innerText()).slice(2));
    await drag(page, await pointIn(card(alice, POSTER), 0.5, 0.1), await pointIn(column(alice, 1), 0.5, 0.8));
    await expect(column(alice, 1)).toContainText(POSTER);

    await bob.network.click();
    for (const peer of [alice, bob]) {
      const moved = column(peer, 1).locator(".wv-draggable", { hasText: "Print the poster" });
      await expect(moved).toContainText("High");
      await expect(moved).toContainText(`▲ ${votes + 1}`);
    }
    await expect(card(alice, POSTER)).toHaveCount(0);
    await card(alice, "Print the poster").getByText("Print the poster").click();
    await expect(drawer(alice).locator("textarea")).toHaveValue("A3, matte");
  });

  test("a card dropped where it was sends nothing", async ({ page }) => {
    const { alice, bob } = await openBoard(page);
    const sent = page.locator("#pkt-count");
    const before = Number(await sent.textContent());
    const grip = await pointIn(card(alice, POSTER), 0.5, 0.1);
    await drag(page, grip, { x: grip.x + 14, y: grip.y + 10 });
    // A vote right after it: the only packet Bob receives
    await card(alice, POSTER).getByRole("button").click();
    await expect(card(bob, POSTER).getByRole("button")).toHaveText("▲ 3");
    expect(Number(await sent.textContent())).toBe(before + 1);
  });

  test("Escape cancels a drag", async ({ page }) => {
    const { alice } = await openBoard(page);
    const from = await pointIn(card(alice, POSTER), 0.5, 0.1);
    await drag(page, from, await pointIn(card(alice, TRAILER)), async () => {
      await expect(card(alice, POSTER)).toHaveClass(/is-lifted/);
      await page.keyboard.press("Escape");
      await expect(dragMarks(alice)).toHaveCount(0);
    });
    await expectBoard(page, [[POSTER, ROOM], [TRAILER], [DATE]]);
    await expect(drawer(alice)).toHaveCount(0);
  });

  test("a drag ends when someone else deletes the card", async ({ page }) => {
    const { alice, bob } = await openBoard(page);
    await drag(page, await pointIn(card(alice, ROOM), 0.5, 0.1), await pointIn(card(alice, DATE)), async () => {
      // Without the mouse, which is busy at Alice's
      await card(bob, ROOM).dispatchEvent("click");
      await drawer(bob).getByRole("button", { name: "Delete" }).dispatchEvent("click");
      await expect(card(alice, ROOM)).toHaveCount(0);
      const { x, y } = await pointIn(card(alice, POSTER));
      await page.mouse.move(x, y);
      await expect(dragMarks(alice)).toHaveCount(0);
    });
    await expectBoard(page, [[POSTER], [TRAILER], [DATE]]);
    await expect(drawer(bob)).toHaveCount(0); // its task is gone
  });

  test("a click opens a drawer, and shows the others who is viewing", async ({ page }) => {
    const { alice, bob } = await openBoard(page);
    await card(alice, POSTER).getByRole("button").click();
    await expect(card(bob, POSTER).getByRole("button")).toHaveText("▲ 3");
    await expect(drawer(alice)).toHaveCount(0); // voting is not opening

    await card(alice, TRAILER).click({ position: { x: 20, y: 25 } });
    await expect(drawer(alice)).toBeVisible();
    await expect(drawer(alice)).toBeFocused(); // not its field: a phone would open its keyboard
    await expect(card(bob, TRAILER).getByRole("img", { name: "Alice" })).toBeVisible();
    await expect(drawer(bob)).toHaveCount(0);

    // Bob sends the task elsewhere while Alice is viewing it
    await card(bob, TRAILER).click({ position: { x: 20, y: 25 } });
    await drawer(bob).getByRole("button", { name: "Done" }).click();
    await expect(column(alice, 2)).toContainText(TRAILER);
    await expect(drawer(alice)).toBeVisible();

    await drawer(alice).press("Escape");
    await expect(drawer(alice)).toHaveCount(0);
    await expect(bob.app.getByRole("img", { name: "Alice" })).toHaveCount(0);
    const outside = await pointIn(column(bob, 0), 0.1, 0.9);
    await page.mouse.click(outside.x, outside.y);
    await expect(drawer(bob)).toHaveCount(0);
  });
});

test.describe("with a finger", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  const touch = (session: CDPSession, type: string, point?: Point) =>
    session.send("Input.dispatchTouchEvent", {
      type: type as "touchStart",
      touchPoints: point ? [{ x: point.x, y: point.y }] : []
    });

  async function slide(session: CDPSession, from: Point, to: Point): Promise<void> {
    for (let i = 1; i <= 12; i++) {
      await touch(session, "touchMove", {
        x: from.x + ((to.x - from.x) * i) / 12,
        y: from.y + ((to.y - from.y) * i) / 12
      });
    }
  }

  const scrollTop = ({ app }: Client) => app.locator("html").evaluate((html) => html.scrollTop);

  /** A swipe leaves some momentum, during which a press only stops the scrolling. */
  async function waitUntilStill(peer: Client): Promise<void> {
    let last = -1;
    await expect(async () => {
      const now = await scrollTop(peer);
      const moved = now !== last;
      last = now;
      expect(moved).toBe(false);
    }).toPass({ intervals: [60] });
  }

  test("a long press drags a card, a quick swipe scrolls", async ({ page }) => {
    const { alice } = await openBoard(page);
    const session = await page.context().newCDPSession(page);
    await page.locator(".pg-sandbox").first().evaluate((frame) => frame.scrollIntoView({ block: "start" }));

    // Brings the card to the middle of the app, whatever there is above it
    await card(alice, ROOM).evaluate((el) =>
      window.scrollBy(0, el.getBoundingClientRect().top - window.innerHeight * 0.55)
    );
    const before = await scrollTop(alice);

    const start = await pointIn(card(alice, ROOM), 0.5, 0.15);
    await touch(session, "touchStart", start);
    await slide(session, start, { x: start.x, y: start.y - 90 });
    await expect(dragMarks(alice)).toHaveCount(0);
    await touch(session, "touchEnd");
    await expect.poll(() => scrollTop(alice)).toBeGreaterThan(before);
    await expectBoard(page, [[POSTER, ROOM], [TRAILER], [DATE]]);

    await waitUntilStill(alice);
    await alice.app.locator("html").evaluate((html, top) => html.scrollTo(0, top), before);
    await waitUntilStill(alice);
    const held = await pointIn(card(alice, ROOM), 0.5, 0.15);
    await touch(session, "touchStart", held);
    await expect(card(alice, ROOM)).toHaveClass(/is-lifted/);
    await slide(session, held, await pointIn(card(alice, POSTER), 0.5, 0.15));
    await touch(session, "touchEnd");
    await expectBoard(page, [[ROOM, POSTER], [TRAILER], [DATE]]);
    expect(await scrollTop(alice)).toBe(before);
  });

  test("a card held near the edge stays under the finger until it moves", async ({ page }) => {
    const { alice } = await openBoard(page);
    const session = await page.context().newCDPSession(page);
    await page.locator(".pg-sandbox").first().evaluate((frame) => frame.scrollIntoView({ block: "start" }));
    // Brings the top of the card 30 px above the bottom of the app
    await card(alice, TRAILER).evaluate((el) =>
      window.scrollBy(0, el.getBoundingClientRect().top - (window.innerHeight - 30))
    );
    const before = await scrollTop(alice);
    const held = await pointIn(card(alice, TRAILER), 0.5, 0.1);

    await touch(session, "touchStart", held);
    await expect(card(alice, TRAILER)).toHaveClass(/is-lifted/);
    const afterFrames = await alice.app.locator("html").evaluate(async (html) => {
      for (let i = 0; i < 20; i++) await new Promise(requestAnimationFrame);
      return html.scrollTop;
    });
    expect(afterFrames).toBe(before);

    await slide(session, held, { x: held.x + 20, y: held.y + 5 });
    await expect.poll(() => scrollTop(alice)).toBeGreaterThan(before);
    await touch(session, "touchEnd");
  });

  test("the app scrolls by itself near its edge, to reach the next columns", async ({ page }) => {
    const { alice } = await openBoard(page);
    const session = await page.context().newCDPSession(page);
    const frame = page.locator(".pg-sandbox").first();
    await frame.evaluate((el) => el.scrollIntoView({ block: "start" }));

    const held = await pointIn(card(alice, POSTER), 0.5, 0.15);
    await touch(session, "touchStart", held);
    await expect(card(alice, POSTER)).toHaveClass(/is-lifted/);
    const bottom = (await pointIn(frame, 0.5, 1)).y - 8;
    await slide(session, held, { x: held.x, y: bottom });
    await expect(card(alice, DATE)).toBeInViewport(); // without moving the finger any more
    await waitUntilStill(alice);
    await slide(session, { x: held.x, y: bottom }, await pointIn(card(alice, DATE), 0.5, 0.9));
    await touch(session, "touchEnd");
    await expectBoard(page, [[ROOM], [TRAILER], [DATE, POSTER]]);
    await expect(dragMarks(alice)).toHaveCount(0);
  });
});
