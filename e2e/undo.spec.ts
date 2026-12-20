import { client, expect, openExample, test } from "./helpers.js";

test("undo brings back a deleted task, with the vote it got meanwhile", async ({ page }) => {
  await openExample(page, "Team Board");
  const [alice, bob] = [client(page, "Alice"), client(page, "Bob")];
  const task = ({ app }: typeof alice) => app.locator(".wv-card", { hasText: "Draw the poster" });
  const vote = (peer: typeof alice) => task(peer).locator(".wv-button");
  await expect(vote(bob)).toHaveText("▲ 2");

  await bob.network.click();
  await alice.app.getByText("Draw the poster").click();
  await alice.app.getByRole("button", { name: "Delete" }).click();
  await expect(task(alice)).toHaveCount(0);
  await vote(bob).click();
  await bob.network.click();
  await expect(task(bob)).toHaveCount(0);

  await alice.app.getByTitle("Undo").click();
  for (const peer of [alice, bob]) {
    await expect(vote(peer)).toHaveText("▲ 3");
    await expect(peer.app.locator(".wv-card").first()).toContainText("Draw the poster"); // where it was
  }
  await alice.app.getByTitle("Redo").click();
  await expect(task(bob)).toHaveCount(0);
});

test("Ctrl+Z in a shared text leaves what others have written", async ({ page }) => {
  await openExample(page, "Shared Notes");
  const [alice, bob] = ["Alice", "Bob"].map((name) => client(page, name as "Alice").app.locator("textarea"));
  const before = await alice!.inputValue();

  await alice!.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("Plan. ");
  await bob!.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("tram 28!");
  await expect(alice!).toHaveValue(`Plan. ${before}tram 28!`);

  await alice!.click();
  await page.keyboard.press("Control+z");
  for (const text of [alice!, bob!]) await expect(text).toHaveValue(`${before}tram 28!`);
  await page.keyboard.press("Control+y");
  for (const text of [alice!, bob!]) await expect(text).toHaveValue(`Plan. ${before}tram 28!`);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+Shift+z");
  for (const text of [alice!, bob!]) await expect(text).toHaveValue(`Plan. ${before}tram 28!`);
});

test("Ctrl+Z undoes the board, but only the typing while in a private field", async ({ page }) => {
  await openExample(page, "Team Board");
  const { app } = client(page, "Alice");
  const cards = app.locator(".wv-card");
  const total = await cards.count();
  const draft = app.getByPlaceholder("Add a task...");
  await draft.fill("New task");
  await draft.press("Enter");
  await expect(cards).toHaveCount(total + 1);

  await page.keyboard.type("x");
  await page.keyboard.press("Control+z");
  await expect(draft).toHaveValue("");
  await expect(cards).toHaveCount(total + 1);

  await app.getByText("Team Board", { exact: true }).click();
  await page.keyboard.press("Control+z");
  await expect(cards).toHaveCount(total);
});
