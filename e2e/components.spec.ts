import { client, drag, expect, openExample, openProgram, pointIn, test } from "./helpers.js";

const PROGRAM = `app "Components" room "components"
shared notes = [{ text: "first", votes: 0 }]
local picked = "nothing"
component Bar(title, on add) {
  row { text(title) button("Add", on click: add()) }
}
component Note(note, label, on pick) {
  card(class: note.votes > 1 && "popular", on click: pick(note.text)) {
    text("\${label}: \${note.text}")
    button("▲ \${note.votes}", on click: note.votes += 1)
  }
}
view {
  Bar("Picked \${picked}", on add: notes.push({ text: "n\${notes.count}", votes: 0 }))
  for n in notes { Note(n, label: "1 of \${notes.count}", on pick(text): picked = text) }
}
style {
  app { --surface: rgb(250, 240, 230); }
  card.popular { border-left-width: 7px; }
  button:hover { color: rgb(1, 2, 3); }
}
`;

test("a component follows its values, writes to shared items, and answers its caller", async ({ page }) => {
  await openProgram(page, PROGRAM);
  const [alice, bob] = [client(page, "Alice").app, client(page, "Bob").app];
  const cards = (app: typeof alice) => app.locator(".wv-card");
  await expect(cards(alice).locator(".wv-text")).toHaveText(["1 of 1: first"]);

  await bob.getByRole("button", { name: "Add" }).click();
  for (const app of [alice, bob]) await expect(cards(app).locator(".wv-text")).toHaveText(["1 of 2: first", "1 of 2: n1"]);

  await cards(alice).last().getByRole("button").click();
  await expect(cards(bob).last().getByRole("button")).toHaveText("▲ 1");
  await expect(alice.getByText("Picked nothing")).toBeVisible(); // voting is not picking
  await cards(alice).last().getByText("n1").click();
  await expect(alice.getByText("Picked n1")).toBeVisible();
  await expect(bob.getByText("Picked nothing")).toBeVisible();
});

test("a style applies to its app, and a class follows its condition", async ({ page }) => {
  await openProgram(page, PROGRAM);
  const { app } = client(page, "Alice");
  const card = app.locator(".wv-card");
  const button = card.getByRole("button");
  await expect(card).toHaveCSS("background-color", "rgb(250, 240, 230)");
  await expect(button).toHaveCSS("background-color", "rgb(250, 240, 230)"); // derived from the same color
  await expect(card).toHaveCSS("border-left-width", "1px");
  await button.click();
  await button.click();
  await expect(card).toHaveCSS("border-left-width", "7px");
  await expect(button).toHaveCSS("color", "rgb(1, 2, 3)");
});

test("the columns of the board are shared: added, renamed and moved, even offline", async ({ page }) => {
  await openExample(page, "Team Board");
  const [alice, bob] = [client(page, "Alice"), client(page, "Bob")];
  const names = ({ app }: typeof alice) => app.locator(".wv-dropzone .wv-input");
  const expectNames = async (peer: typeof alice, expected: string[]) => {
    await expect(names(peer)).toHaveCount(expected.length);
    for (const [i, name] of expected.entries()) await expect(names(peer).nth(i)).toHaveValue(name);
  };
  await expectNames(bob, ["To do", "Doing", "Done"]);

  await alice.network.click();
  await names(alice).first().fill("Ideas");
  await alice.app.getByRole("button", { name: "+ Add a column" }).click();
  await bob.app.getByTitle("Put this column first").last().click();
  await expectNames(bob, ["Done", "To do", "Doing"]);

  await alice.network.click();
  for (const peer of [alice, bob]) await expectNames(peer, ["Done", "Ideas", "Doing", "New column"]);
  await expect(bob.app.locator(".wv-dropzone").first()).toContainText("Pick a date"); // the tasks followed
});

test("searching the board is private, and a task found can still be moved", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1500 });
  await openExample(page, "Team Board");
  const [alice, bob] = [client(page, "Alice").app, client(page, "Bob").app];
  await alice.getByPlaceholder("Search").fill("the");
  await alice.getByRole("combobox").selectOption("Normal");
  const found = alice.locator(".wv-card");
  await expect(found).toHaveCount(2); // the room and the trailer
  await expect(bob.locator(".wv-card")).toHaveCount(4);

  const room = found.filter({ hasText: "Book the room" });
  await drag(page, await pointIn(room, 0.5, 0.08), await pointIn(found.filter({ hasText: "Record the trailer" }), 0.5, 0.95));
  await expect(bob.locator(".wv-dropzone").nth(1).locator(".wv-card")).toHaveCount(2);
  await expect(bob.locator(".wv-dropzone").first().locator(".wv-card")).toHaveText([/Draw the poster/]);
});
