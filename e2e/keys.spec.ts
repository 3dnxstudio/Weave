import type { Locator } from "@playwright/test";
import { client, expect, openExample, openProgram, test } from "./helpers.js";

type App = ReturnType<typeof client>["app"];

test("shortcuts follow the letters of the keyboard, and leave alone whoever is typing", async ({ page }) => {
  await openProgram(page, `app "Keys" room "r"
local log = ""
local draft = ""
local size = 5
local isOpen = false
view
  on key("A") -> log = log + "a"
  on key("?") -> log = log + "?"
  on key("Enter") -> log = log + "e"
  on key("Left") -> log = log + "l"
  on key("Mod+D") -> log = log + "d"
{
  text("Log: \${log}.")
  text("Size: \${size}")
  input(bind: draft, placeholder: "Write")
  slider(bind: size, min: 0, max: 10)
  button("Open", on click: isOpen = true)
  modal(open: isOpen, title: "Window", on close: isOpen = false) { text("Inside") }
}`);
  const { app } = client(page, "Alice");
  const log = (text: string) => expect(app.getByText(/^Log:/)).toHaveText(`Log: ${text}.`);
  const { keyboard } = page;
  await app.getByText(/^Log:/).click();
  for (const keys of ["a", "Shift+?", "Enter", "Control+d", "Shift+a", "Control+a"]) await keyboard.press(keys);
  await log("a?ed"); // neither Shift+A nor Ctrl+A

  // A French keyboard: the key that shows an A is at the place of the American Q
  const send = (key: string, code: string) =>
    app.locator("body").evaluate(
      (body, init) => !body.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true })),
      { key, code }
    );
  expect([await send("q", "KeyA"), await send("a", "KeyQ")]).toEqual([false, true]);
  await log("a?eda");

  // Held: an arrow goes on, a letter does not
  for (const key of ["ArrowLeft", "a"]) {
    for (let i = 0; i < 3; i++) await keyboard.down(key);
    await keyboard.up(key);
  }
  await log("a?edallla");

  await app.getByPlaceholder("Write").click();
  for (const keys of ["a", "Shift+?", "Enter", "ArrowLeft"]) await keyboard.press(keys);
  await expect(app.getByPlaceholder("Write")).toHaveValue("a?");
  await app.locator("input[type=range]").focus();
  await keyboard.press("ArrowLeft");
  await expect(app.getByText("Size: 4")).toBeVisible();
  await log("a?edallla");
  await keyboard.press("a"); // a slider has no use for it
  await log("a?edalllaa");

  await app.getByRole("button", { name: "Open" }).focus();
  await keyboard.press("Enter"); // for the button
  await expect(app.getByText("Inside")).toBeVisible();
  await keyboard.press("a");
  await keyboard.press("Escape");
  await expect(app.getByText("Inside")).toHaveCount(0);
  await log("a?edalllaa");
  await keyboard.press("a");
  await log("a?edalllaaa");
});

test("WeaveBoard can be used with the keyboard, and a text being written is safe", async ({ page }) => {
  await openExample(page, "WeaveBoard");
  const [alice, bob] = [client(page, "Alice").app, client(page, "Bob").app];
  const { keyboard } = page;
  const ellipses = (app: App): Locator => app.locator(".wv-ellipse");
  const x = (shape: Locator): Promise<number> => shape.evaluate((el) => parseFloat(el.style.translate));
  const shapes = bob.locator(".wv-world :is(.wv-shape, .wv-card)");
  await expect(shapes).toHaveCount(6);

  await ellipses(alice).click();
  await keyboard.press("ArrowRight");
  await keyboard.press("ArrowRight");
  await expect.poll(() => x(ellipses(bob))).toBe(45);
  await keyboard.press("Control+d");
  await expect(ellipses(bob)).toHaveCount(2);
  await keyboard.press("ArrowRight"); // only the copy is selected
  await expect.poll(() => x(ellipses(bob).last())).toBe(75);
  expect(await x(ellipses(bob).first())).toBe(45);
  await keyboard.press("Delete");
  await expect(ellipses(bob)).toHaveCount(1);

  await ellipses(alice).click();
  const field = alice.getByPlaceholder("Text");
  await field.click();
  await keyboard.press("Control+a");
  await keyboard.type("Aaron");
  await keyboard.press("Backspace");
  await expect(ellipses(bob)).toHaveText("Aaro");
  await expect(shapes).toHaveCount(6);

  await alice.getByText("WeaveBoard").click(); // leaves the field
  for (const key of ["r", "o", "a", "n"]) await keyboard.press(key);
  await expect(shapes).toHaveCount(10);
  await keyboard.press("+");
  await expect(alice.getByTitle("Back to the start")).toHaveText("125%");
  await keyboard.press("-");
  await expect(alice.getByTitle("Back to the start")).toHaveText("100%");

  await keyboard.press("Control+a");
  await expect(alice.getByText("8 selected")).toBeVisible(); // not the attached arrows
  await keyboard.press("Escape");
  await expect(alice.getByText("8 selected")).toHaveCount(0);
  await keyboard.press("Control+a");
  await keyboard.press("Backspace");
  await expect(shapes).toHaveCount(0);
  await keyboard.press("Control+z");
  await expect(shapes).toHaveCount(10);
});
