import type { Locator } from "@playwright/test";
import { client, expect, openExample, openProgram, test } from "./helpers.js";

const PROGRAM = `app "Text" room "text"
shared body @text = "one two three"
view { textarea(bind: body) text("\${body.count} characters") }
`;

const field = (app: ReturnType<typeof client>["app"]): Locator => app.locator("textarea");

/** Edits a field as its user would, without taking the focus from the other client. */
async function editFromAfar(target: Locator, start: number, end: number, text: string): Promise<void> {
  await target.evaluate(
    (el: HTMLTextAreaElement, [from, to, inserted]) => {
      el.setRangeText(inserted as string, from as number, to as number, "end");
      el.dispatchEvent(new InputEvent("input", { bubbles: true }));
    },
    [start, end, text] as const
  );
}

const select = (target: Locator, start: number, end = start) =>
  target.evaluate((el: HTMLTextAreaElement, [from, to]) => el.setSelectionRange(from!, to!), [start, end]);

test("what two people write offline in the same text is merged", async ({ page }) => {
  await openExample(page, "Shared Notes");
  const [alice, bob] = [client(page, "Alice"), client(page, "Bob")];
  const before = await field(alice.app).inputValue();

  await alice.network.click();
  await field(alice.app).click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("Plan. ");
  await field(bob.app).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("tram 28!");
  await expect(field(alice.app)).toHaveValue(`Plan. ${before}`);
  await expect(field(bob.app)).toHaveValue(`${before}tram 28!`);

  await alice.network.click();
  for (const { app } of [alice, bob]) await expect(field(app)).toHaveValue(`Plan. ${before}tram 28!`);
});

test("the caret and the selection follow the text when others write around them", async ({ page }) => {
  await openProgram(page, PROGRAM);
  const [alice, bob] = [field(client(page, "Alice").app), field(client(page, "Bob").app)];

  // Alice is writing after "two" while Bob changes both ends of the text
  await alice.click();
  await select(alice, 7);
  await page.keyboard.type("!");
  await expect(bob).toHaveValue("one two! three");
  await editFromAfar(bob, 0, 3, "first");
  await expect(alice).toHaveValue("first two! three");
  await page.keyboard.type("?");
  await expect(bob).toHaveValue("first two!? three");
  await editFromAfar(bob, 17, 17, " four");
  await expect(alice).toHaveValue("first two!? three four");
  await page.keyboard.type(".");
  await expect(bob).toHaveValue("first two!?. three four");

  // A selected word stays selected, and typing replaces it
  await select(alice, 13, 18);
  await editFromAfar(bob, 0, 6, "");
  await expect(alice).toHaveValue("two!?. three four");
  expect(await alice.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe("three");
  await page.keyboard.type("3");
  for (const target of [alice, bob]) await expect(target).toHaveValue("two!?. 3 four");
});

test("several passages changed at once do not move the caret", async ({ page }) => {
  await openProgram(page, PROGRAM);
  const [alice, bob] = [client(page, "Alice"), client(page, "Bob")];
  await field(alice.app).click();
  await select(field(alice.app), 7); // after "two"
  await bob.network.dispatchEvent("click");
  await editFromAfar(field(bob.app), 0, 0, ">>> ");
  await editFromAfar(field(bob.app), 17, 17, " <<<");
  await editFromAfar(field(bob.app), 4, 7, "1");
  await bob.network.dispatchEvent("click");
  await expect(field(alice.app)).toHaveValue(">>> 1 two three <<<");
  await page.keyboard.type("X");
  for (const { app } of [alice, bob]) await expect(field(app)).toHaveValue(">>> 1 twoX three <<<");
});

test("a character being composed is not interrupted by what others write", async ({ page }) => {
  await openProgram(page, PROGRAM);
  const [alice, bob] = [field(client(page, "Alice").app), field(client(page, "Bob").app)];
  await alice.click();

  // What an input method does: it starts, changes its text, then confirms it
  const compose = (event: "compositionstart" | "compositionend" | null, text: string, length: number) =>
    alice.evaluate(
      (el: HTMLTextAreaElement, [type, inserted, replaced]) => {
        if (type === "compositionstart") el.dispatchEvent(new CompositionEvent(type));
        if (type !== "compositionend") {
          el.setRangeText(inserted as string, 3, 3 + (replaced as number), "end");
          el.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
        } else {
          el.dispatchEvent(new CompositionEvent(type));
        }
      },
      [event, text, length] as const
    );

  await compose("compositionstart", "に", 0);
  await expect(bob).toHaveValue("oneに two three");
  await editFromAfar(bob, 0, 0, "zero ");
  await expect(bob).toHaveValue("zero oneに two three");
  await expect(alice).toHaveValue("oneに two three"); // untouched for now
  await compose(null, "にほん", 1);
  await expect(bob).toHaveValue("zero oneにほん two three");
  await compose("compositionend", "", 0);
  for (const target of [alice, bob]) await expect(target).toHaveValue("zero oneにほん two three");
  await page.keyboard.type("!");
  await expect(bob).toHaveValue("zero oneにほん! two three");
});

test("a late joiner and a reconnection get the whole text", async ({ page }) => {
  await openProgram(page, PROGRAM);
  const alice = client(page, "Alice");
  await editFromAfar(field(alice.app), 13, 13, " 😀 four");
  await expect(field(client(page, "Bob").app)).toHaveValue("one two three 😀 four");
  await page.getByRole("button", { name: "Add Charlie" }).click();
  await expect(field(client(page, "Charlie").app)).toHaveValue("one two three 😀 four");
  await expect(client(page, "Charlie").app.getByText("21 characters")).toBeVisible();
});
