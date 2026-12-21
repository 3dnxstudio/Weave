import type { Locator } from "@playwright/test";
import { client, drag, expect, openExample, openProgram, pointIn, test } from "./helpers.js";

const PROGRAM = `app "Text" room "text"
shared body @text = "one two three"
view { textarea(bind: body) text("\${body.count} characters") }
`;
/** The same text, in an item of a list. */
const NOTE = `app "Text" room "text"
shared notes = [{ body @text: "one two three" }]
view { for note in notes { textarea(bind: note.body) } }
`;
/** A single field that shows a note, then the other one. */
const PAGES = `app "Pages" room "pages"
shared notes = [{ body @text: "first note" }, { body: "second one" }, { body: "third" }]
local open = 0
component Editor(note) { input(bind: note.body, on enter: open += 1) }
view {
  Editor(notes[open])
  button("Next", on click: open += 1)
  for note in notes { card { text(note.body) } }
}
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

test("what two people write offline in the same note is merged, while a third one moves it", async ({ page }) => {
  await page.setViewportSize({ width: 1900, height: 1000 });
  await openExample(page, "WeaveBoard");
  await page.getByRole("button", { name: "Add Charlie" }).click();
  const [alice, bob, charlie] = [client(page, "Alice"), client(page, "Bob"), client(page, "Charlie")];
  const note = (app: typeof alice.app): Locator => app.locator(".wv-viewport .wv-card");
  const place = (): Promise<string[]> =>
    Promise.all([alice, bob, charlie].map(({ app }) => note(app).evaluate((el) => `${el.style.left} ${el.style.top}`)));
  const before = await field(charlie.app).inputValue();
  const [start] = await place();

  for (const { network } of [alice, bob, charlie]) await network.click();
  await field(alice.app).click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("Tip: ");
  await field(bob.app).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(", or zoom");
  await drag(page, await pointIn(note(charlie.app), 0.5, 0.03), await pointIn(note(charlie.app), 0.8, 0.5));
  await expect(field(alice.app)).toHaveValue(`Tip: ${before}`);
  await expect(field(bob.app)).toHaveValue(`${before}, or zoom`);
  const [, , moved] = await place();
  expect(moved).not.toBe(start);
  expect((await place()).slice(0, 2)).toEqual([start, start]);

  for (const { network } of [alice, bob, charlie]) await network.click();
  for (const { app } of [alice, bob, charlie]) await expect(field(app)).toHaveValue(`Tip: ${before}, or zoom`);
  await expect.poll(place).toEqual([moved, moved, moved]);

  // Ctrl+Z in the note only takes back what was typed here
  await field(alice.app).click();
  await page.keyboard.press("Control+z");
  for (const { app } of [alice, bob, charlie]) await expect(field(app)).toHaveValue(`${before}, or zoom`);
});

test("a field that goes from one note to another writes in the one it shows", async ({ page }) => {
  await openProgram(page, PAGES);
  const [alice, bob] = [client(page, "Alice").app, client(page, "Bob").app];
  const notes = (app: typeof alice): Locator => app.locator(".wv-card");
  const editor = (app: typeof alice): Locator => app.locator("input");
  await editor(alice).click();
  await select(editor(alice), 5);
  await page.keyboard.type("!");
  await expect(notes(bob)).toHaveText(["first! note", "second one", "third"]);

  // The caret had a place in the former text only
  await page.keyboard.press("Enter");
  await page.keyboard.type("?");
  await editFromAfar(editor(bob), 0, 5, "1st");
  for (const app of [alice, bob]) await expect(notes(app)).toHaveText(["1st! note", "second one?", "third"]);
  await expect(editor(alice)).toHaveValue("second one?");

  // Moved on while a character is being composed
  await editor(alice).dispatchEvent("compositionstart");
  await alice.getByRole("button", { name: "Next" }).click();
  await expect(editor(alice)).toHaveValue("third");
  await editor(alice).dispatchEvent("compositionend");
  await expect(notes(bob)).toHaveText(["1st! note", "second one?", "third"]);
});

for (const [where, program] of [["a variable", PROGRAM], ["a note", NOTE]] as const) {
  test(`the caret and the selection follow the text of ${where} when others write around them`, async ({ page }) => {
    await openProgram(page, program);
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

  test(`a character being composed in ${where} is not interrupted by what others write`, async ({ page }) => {
    await openProgram(page, program);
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
}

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

test("a late joiner and a reconnection get the whole text", async ({ page }) => {
  await openProgram(page, PROGRAM);
  const alice = client(page, "Alice");
  await editFromAfar(field(alice.app), 13, 13, " 😀 four");
  await expect(field(client(page, "Bob").app)).toHaveValue("one two three 😀 four");
  await page.getByRole("button", { name: "Add Charlie" }).click();
  await expect(field(client(page, "Charlie").app)).toHaveValue("one two three 😀 four");
  await expect(client(page, "Charlie").app.getByText("21 characters")).toBeVisible();
});
