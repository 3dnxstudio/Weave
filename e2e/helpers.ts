import { expect, test as base, type FrameLocator, type Locator, type Page } from "@playwright/test";

interface Options {
  /** Console errors a test expects, because the browser reports them whatever the app does. */
  expectedErrors: RegExp | null;
}

/** Every test also fails if a page, or one of its clients, reports an error in the console. */
export const test = base.extend<Options & { noConsoleErrors: void }>({
  expectedErrors: [null, { option: true }],
  noConsoleErrors: [
    async ({ context, expectedErrors }, use) => {
      const errors: string[] = [];
      context.on("weberror", (error) => errors.push(String(error.error())));
      context.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      await use();
      expect(errors.filter((text) => !expectedErrors?.test(text)), "errors in the console").toEqual([]);
    },
    { auto: true }
  ]
});

export { expect };

export interface Client {
  app: FrameLocator;
  /** "Go offline", then "Reconnect". */
  network: Locator;
}

/** One of the clients shown side by side in the Playground. */
export function client(page: Page, name: "Alice" | "Bob" | "Charlie"): Client {
  const box = page.locator(".pg-client-frame", { has: page.locator(".pg-client-id", { hasText: name }) });
  return { app: box.frameLocator("iframe"), network: box.locator(".pg-offline-btn") };
}

/**
 * Waits until every client reacts to the mouse. For a moment after a frame appears, the browser does not
 * send it any event yet: a click would be lost without an error. Clients out of the screen are skipped.
 */
export async function waitForClients(page: Page): Promise<void> {
  for (const frame of await page.locator(".pg-sandbox").all()) {
    const { x, y } = await pointIn(frame, 0.5, 0.05);
    if (y < 0 || y >= page.viewportSize()!.height) continue;
    const html = frame.contentFrame().locator("html");
    await html.evaluate((el) => {
      el.removeAttribute("data-reached"); // Left by a previous call
      addEventListener("pointermove", () => el.setAttribute("data-reached", ""), { once: true });
    });
    await expect(async () => {
      await page.mouse.move(x, y);
      await page.mouse.move(x + 1, y);
      await expect(html).toHaveAttribute("data-reached", "", { timeout: 100 });
    }).toPass();
  }
}

export async function openPlayground(page: Page, path = "/"): Promise<void> {
  await page.goto(path);
  await waitForClients(page);
}

export async function openExample(page: Page, label: string): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: label, exact: true }).click();
  await waitForClients(page);
}

/** Opens a program the way a share link does. */
export async function openProgram(page: Page, source: string): Promise<void> {
  await openPlayground(page, `/#code=${Buffer.from(source, "utf8").toString("base64url")}`);
}

export interface Point {
  x: number;
  y: number;
}

/** Point of an element, given as fractions of its size. */
/** Scrolls to the first client, then waits: until the browser knows where the frames are, a touch on them is lost. */
export async function scrollToClients(page: Page): Promise<void> {
  await page.locator(".pg-sandbox").first().evaluate((frame) => frame.scrollIntoView({ block: "start" }));
  await waitForClients(page);
}

export async function pointIn(target: Locator, fx = 0.5, fy = 0.5): Promise<Point> {
  const box = await target.boundingBox();
  if (!box) throw new Error(`Not visible: ${target}`);
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
}

/** Drags with the mouse. `midway` runs at the destination, before releasing the button. */
export async function drag(page: Page, from: Point, to: Point, midway?: () => Promise<void>): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await midway?.();
  await page.mouse.up();
}

/** Runs in the page: everything `IndexedDBStorage` has saved, as text. */
export async function savedRooms(): Promise<string> {
  const done = <T>(request: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  const texts: string[] = [];
  for (const { name } of await indexedDB.databases()) {
    const db = await done(indexedDB.open(name!));
    for (const store of db.objectStoreNames) {
      texts.push(JSON.stringify(await done(db.transaction(store).objectStore(store).getAll())));
    }
    db.close();
  }
  return texts.join();
}
