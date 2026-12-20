import { client, drag, expect, openExample, openPlayground, pointIn, test } from "./helpers.js";

test("offline votes add up after reconnecting, and the guide follows", async ({ page }) => {
  await openPlayground(page);
  const alice = client(page, "Alice");
  const bob = client(page, "Bob");
  const guide = page.locator("#guide");
  const vote = ({ app }: typeof alice) => app.locator(".wv-card .wv-button").first();

  await expect(vote(bob)).toHaveText("▲ 3");
  await expect(guide).toContainText("Change something in Alice's app.");
  await vote(alice).click();
  await expect(vote(bob)).toHaveText("▲ 4");
  await expect(guide).toContainText("Now take Alice offline.");

  await alice.network.click();
  await vote(alice).click();
  await vote(bob).click();
  for (const peer of [alice, bob]) await expect(vote(peer)).toHaveText("▲ 5");
  await expect(guide).toContainText("1 change made offline.");

  await alice.network.click();
  for (const peer of [alice, bob]) await expect(vote(peer)).toHaveText("▲ 6");
  await expect(guide).toContainText("Merged.");
});

// A button must not move away from the pointer because the text above it changes. Verdana is about as wide
// as the default font of Linux, with which the hint used to wrap.
for (const width of [390, 800, 1024, 1280, 1440, 1920]) {
  test(`the apps do not move when the guide changes (${width} px wide)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await page.addStyleTag({ content: ":root { --sans: Verdana, 'DejaVu Sans', sans-serif !important; }" });
    const alice = client(page, "Alice");
    const vote = alice.app.locator(".wv-card .wv-button").first();
    const top = () => page.locator("#clients-grid").evaluate((grid) => Math.round(grid.getBoundingClientRect().top));
    const steps: Record<string, number> = {};
    const step = async (title: string) => {
      await expect(page.locator("#guide")).toContainText(title);
      steps[title] = await top();
    };

    await step("Change something");
    await vote.dispatchEvent("click");
    await step("Now take Alice offline");
    await alice.network.dispatchEvent("click");
    await step("They are cut off");
    await vote.dispatchEvent("click");
    await step("1 change made offline");
    await alice.network.dispatchEvent("click");
    await step("Merged");
    expect(new Set(Object.values(steps)).size, JSON.stringify(steps)).toBe(1);
  });
}

test("each client sees the pointer of the other", async ({ page }) => {
  await page.goto("/"); // without moving the mouse over the clients yet
  for (const [mine, theirs] of [["Alice", "Bob"], ["Bob", "Alice"]] as const) {
    const seen = client(page, theirs).app.locator(".wv-cursor", { hasText: mine });
    await expect(seen).toBeHidden();
    const { x, y } = await pointIn(client(page, mine).app.locator(".wv-card").first());
    await expect(async () => {
      await page.mouse.move(x, y);
      await page.mouse.move(x + 5, y);
      await expect(seen).toBeVisible({ timeout: 200 });
    }).toPass();
  }
});

test("packets travel on the thread, which is cut offline", async ({ page }) => {
  await openPlayground(page);
  const alice = client(page, "Alice");
  const packets = page.locator(".pg-packet:not(.is-presence)");
  await expect(page.locator(".pg-thread:not(.is-loose)")).toHaveCount(2);

  await page.getByLabel("Latency").fill("2000");
  await alice.app.locator(".wv-card .wv-button").first().click();
  await expect(packets).not.toHaveCount(0);
  await alice.network.click();
  await expect(page.locator(".pg-packet")).toHaveCount(0);
  await expect(page.locator(".pg-thread.is-loose")).toHaveCount(2);
});

test("editing the code keeps the data", async ({ page }) => {
  await openPlayground(page);
  const alice = client(page, "Alice");
  await alice.app.getByPlaceholder("Share an idea...").fill("Kept");
  await alice.app.getByRole("button", { name: "Add" }).click();
  await expect(client(page, "Bob").app.getByText("Kept")).toBeVisible();

  const editor = page.getByLabel("Weave source");
  await editor.fill((await editor.inputValue()).replace('"Add"', '"Send"'));
  for (const name of ["Alice", "Bob"] as const) {
    await expect(client(page, name).app.getByRole("button", { name: "Send" })).toBeVisible();
    await expect(client(page, name).app.getByText("Kept")).toBeVisible();
  }
});

test("the colored code stays exactly over the text", async ({ page }) => {
  await openPlayground(page);
  const editor = page.getByLabel("Weave source");
  const colors = page.locator("#editor-colors");
  for (const source of [
    await editor.inputValue(),
    'shared a = "x // y"\n// é <b>&amp;</b>\n/* never closed',
    'text("a ${b.c + 1} d") "unterminated <img src=x onerror=alert(1)>',
    "\n\n  \t#$"
  ]) {
    await editor.fill(source);
    expect(await colors.evaluate((el) => el.textContent)).toBe(source);
  }
  const metrics = (el: Element): string => {
    const s = getComputedStyle(el);
    return [s.fontFamily, s.fontSize, s.lineHeight, s.padding, s.letterSpacing, s.tabSize, s.fontVariantLigatures].join();
  };
  expect(await editor.evaluate(metrics)).toBe(await colors.evaluate(metrics));
});

test("errors are underlined and stop the clients", async ({ page }) => {
  await openExample(page, "Caught errors");
  await expect(page.locator("#editor-marks .hl-error")).toHaveText(["score = 0", "p.cursor.x = 0"]);
  await expect(page.locator(".pg-client-frame")).toHaveCount(0);
  await expect(page.locator("#guide")).toContainText("Caught before running.");
});

test("sticky notes follow the pointer, and a double-click only adds one on the canvas", async ({ page }) => {
  await openExample(page, "Live Stickies");
  const alice = client(page, "Alice");
  const bobNotes = client(page, "Bob").app.locator(".wv-canvas .wv-card");
  await expect(bobNotes).toHaveCount(2);

  const before = (await bobNotes.first().boundingBox())!;
  const grip = await pointIn(alice.app.locator(".wv-canvas .wv-card").first(), 0.04, 0.06);
  await drag(page, grip, { x: grip.x + 64, y: grip.y + 40 });
  await expect(async () => {
    const after = (await bobNotes.first().boundingBox())!;
    expect([Math.round(after.x - before.x), Math.round(after.y - before.y)]).toEqual([64, 40]);
  }).toPass();

  await alice.app.locator(".wv-canvas textarea").first().dblclick();
  await alice.app.locator(".wv-canvas").dblclick({ position: { x: 300, y: 20 } });
  await expect(bobNotes).toHaveCount(3); // and not 4
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the page fits and shows the apps before the code", async ({ page }) => {
    await openPlayground(page);
    await expect(client(page, "Bob").app.locator(".wv-card").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    const app = (await page.locator(".pg-client-frame").first().boundingBox())!;
    const code = (await page.getByLabel("Weave source").boundingBox())!;
    expect(app.y).toBeLessThan(code.y);
  });
});
