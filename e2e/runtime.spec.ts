import { randomUUID } from "node:crypto";
import { client, drag, expect, openPlayground, openProgram, pointIn, savedRooms, test } from "./helpers.js";
import { DEV_URL } from "./playwright.config.js";

const LIST = `app "List" room "list"
shared items = []
local clicks = 0
action add() { items.push({ name: "item \${items.count}", done: false }) }
view {
  button("Add", on click: add)
  text("clicks: \${clicks}")
  row(on drop(item, index): items.move(item, index)) {
    for item in items {
      card(draggable: item, on click: clicks += 1) { input(bind: item.name) checkbox(bind: item.done) }
    }
  }
  button("First last", on click: items.move(items[0], items.count))
}
`;

test("lists of simple values follow their changes, shared or not", async ({ page }) => {
  await openProgram(
    page,
    `shared tags = ["red", "blue", "red"]
local names = ["a", "b"]
view {
  for tag in tags { row { text(tag) button("Remove \${tag}", on click: tags.remove(tag)) } }
  if tags.contains("green") { badge("has green") }
  button("Green", on click: tags.push("green"))
  button("No red", on click: tags = tags.filter(t -> t != "red"))
  for name in names { tag(name) }
  button("Rename", on click: names = ["c", "b"])
}`
  );
  const [alice, bob] = [client(page, "Alice").app, client(page, "Bob").app];
  const press = (name: string): Promise<void> => alice.getByRole("button", { name, exact: true }).first().click();
  const expectTags = async (...tags: string[]): Promise<void> => {
    for (const app of [alice, bob]) await expect(app.locator(".wv-text")).toHaveText(tags);
  };
  await expectTags("red", "blue", "red");
  await press("Remove red");
  await expectTags("blue", "red");
  await press("Green");
  await expectTags("blue", "red", "green");
  await expect(bob.locator(".wv-badge")).toHaveText("has green");
  await press("No red");
  await expectTags("blue", "green");
  await press("Rename");
  await expect(alice.locator(".wv-tag")).toHaveText(["c", "b"]);
});

test.describe("a program with an expression that fails", () => {
  test.use({ expectedErrors: /Cannot read properties of null/ });

  test("still shows the rest, and what changes there", async ({ page }) => {
    await openProgram(
      page,
      `local user = { name: "Ana" }
local n = 0
view {
  text(user.name.toUpperCase())
  badge("n=\${n}")
  button("Break", on click: user = null)
  button("Plus", on click: n += 1)
}`
    );
    const { app } = client(page, "Alice");
    const error = page.waitForEvent("console", (message) => message.type() === "error");
    await app.getByRole("button", { name: "Break" }).click();
    expect((await error).text()).toContain("Line 4 of the program:");
    await app.getByRole("button", { name: "Plus" }).click();
    await app.getByRole("button", { name: "Plus" }).click();
    await expect(app.locator(".wv-badge")).toHaveText("n=2");
  });
});

test.describe("a program starting with an open modal", () => {
  // The frames have not been used yet, so the browser refuses to give them the focus
  test.use({ expectedErrors: /focus-without-user-activation/ });

  test("shows it to everyone, and each one closes their own", async ({ page }) => {
    await openProgram(
      page,
      `shared n = 0
local open = true
view {
  button("Add", on click: n += 1)
  modal(open: open, title: "Welcome \${n}", on close: open = false) { input(placeholder: "Name") }
}`
    );
    const [alice, bob] = [client(page, "Alice").app, client(page, "Bob").app];
    for (const app of [alice, bob]) await expect(app.getByRole("dialog", { name: "Welcome 0" })).toBeVisible();

    await bob.getByRole("button", { name: "Close" }).click();
    await expect(bob.getByRole("dialog")).toHaveCount(0);
    await bob.getByRole("button", { name: "Add" }).click();
    await expect(alice.getByRole("dialog", { name: "Welcome 1" })).toBeVisible(); // follows the state
  });
});

test("items of a row are sorted from left to right", async ({ page }) => {
  await openProgram(page, LIST);
  const [alice, bob] = [client(page, "Alice").app, client(page, "Bob").app];
  for (let i = 0; i < 3; i++) await alice.getByRole("button", { name: "Add" }).click();
  const fields = bob.locator(".wv-card .wv-input");
  await expect(fields).toHaveCount(3);

  // Takes the first card by its edge, as a drag does not start from a field
  const cards = alice.locator(".wv-draggable");
  await drag(page, await pointIn(cards.first(), 0.5, 0.04), await pointIn(cards.nth(1), 0.9, 0.5), async () => {
    const line = (await alice.locator(".wv-drop-line").boundingBox())!;
    expect(line.height).toBeGreaterThan(line.width);
  });
  for (const [i, name] of ["item 1", "item 0", "item 2"].entries()) await expect(fields.nth(i)).toHaveValue(name);

  // Fields inside a card do not count as clicks on it
  await alice.getByRole("checkbox").first().check();
  await expect(bob.getByRole("checkbox").first()).toBeChecked();
  await expect(alice.getByText("clicks: 0")).toBeVisible();
});

test("reordering does not take the focus away from the app being used", async ({ page }) => {
  await openProgram(page, LIST);
  const [alice, bob] = [client(page, "Alice").app, client(page, "Bob").app];
  for (let i = 0; i < 3; i++) await alice.getByRole("button", { name: "Add" }).click();

  // Bob was typing in the second item. Moving the first one to the end moves its node.
  const bobFields = bob.locator(".wv-card .wv-input");
  await bobFields.nth(1).click();
  await alice.locator(".wv-card .wv-input").last().click();
  await page.keyboard.press("End");
  await alice.getByRole("button", { name: "First last" }).dispatchEvent("click");
  await expect(bobFields.last()).toHaveValue("item 0");
  await page.keyboard.type("!");
  await expect(bobFields.nth(1)).toHaveValue("item 2!");
  await expect(bobFields.first()).toHaveValue("item 1");
});

test("two real tabs: a field keeps its focus when someone else moves its item", async ({ context }) => {
  // Standalone tabs run the source kept in the storage, synced over BroadcastChannel
  await context.addInitScript((source) => {
    if (window.top === window && location.protocol === "http:") localStorage.setItem("weave-playground-source", source);
  }, LIST);
  const open = async () => {
    const page = await context.newPage();
    await openPlayground(page, "/?standalone=1");
    const app = page.frameLocator("iframe");
    return { page, app };
  };
  const alice = await open();
  const bob = await open();
  for (let i = 0; i < 3; i++) await alice.app.getByRole("button", { name: "Add" }).click();

  const fields = bob.app.locator(".wv-card .wv-input");
  // Moving the first item to the end moves the node of the second one
  const field = fields.nth(1);
  await expect(field).toHaveValue("item 1");
  await field.click();
  await field.evaluate((el: HTMLInputElement) => el.setSelectionRange(0, 4));
  await alice.app.getByRole("button", { name: "First last" }).click();
  await expect(fields.last()).toHaveValue("item 0");
  await bob.page.keyboard.type("ITEM");
  for (const { app } of [alice, bob]) await expect(app.locator(".wv-card .wv-input").first()).toHaveValue("ITEM 1");
});

test("weave dev syncs two browsers through its relay, and keeps the data after a reload", async ({ browser }) => {
  const room = randomUUID();
  // Separate contexts share nothing but the relay
  const open = async (name: string) => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${DEV_URL}/?room=${room}&name=${name}`);
    return page;
  };
  const alice = await open("Alice");
  const bob = await open("Bob");
  const card = (page: typeof alice, name: string) => page.locator(".wv-draggable", { hasText: name });

  for (const name of ["Poster", "Trailer"]) {
    await alice.getByPlaceholder("Add a task...").fill(name);
    await alice.keyboard.press("Enter");
  }
  await expect(card(bob, "Trailer")).toBeVisible();
  await drag(bob, await pointIn(card(bob, "Trailer"), 0.5, 0.1), await pointIn(bob.locator(".wv-dropzone").nth(1)));
  await expect(alice.locator(".wv-dropzone").nth(1)).toContainText("Trailer");

  await bob.close();
  await expect(alice.getByText("Online (1)")).toBeVisible();
  // Saves are grouped: reloading before this one would lose it
  await expect.poll(() => alice.evaluate(savedRooms)).toContain('"column":{"kind":"lww","value":"000000000000000-000002-"');
  await alice.reload();
  await expect(alice.locator(".wv-dropzone").nth(1)).toContainText("Trailer");
  await expect(alice.locator(".wv-dropzone").nth(0)).toContainText("Poster");
  await Promise.all([alice.context().close(), bob.context().close()]);
});
