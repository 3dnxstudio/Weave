import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { client, expect, openProgram, test } from "./helpers.js";

const SQUARE = (color: string): string => `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="${color}"/></svg>`;

test("images of the program are shown, and nothing else is loaded", async ({ page }) => {
  const folder = await mkdtemp(join(tmpdir(), "weave-image-"));
  await writeFile(join(folder, "red.svg"), SQUARE("red"));
  await writeFile(join(folder, "blue.svg"), SQUARE("blue"));
  const program = `app "Images" room "r"
shared picture = "red.svg"
view {
  image(picture, label: "The picture")
  image("blue.svg", w: 80, h: 80)
  button("Blue", on click: picture = "blue.svg")
  button("Elsewhere", on click: picture = "http://elsewhere.test/spy.png")
  stage(w: 100, h: 100) { sprite(x: 50, y: 50, size: 20, image: "red.svg") }
}`;
  const { bundleWeaveToHtml } = await import("../packages/cli/dist/index.js");
  const { html } = await bundleWeaveToHtml(program, { folder });
  await rm(folder, { recursive: true, force: true });
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await page.route("http://app.test/**", (route) => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://app.test/");

  const picture = page.getByAltText("The picture");
  const size = () => picture.evaluate((image: HTMLImageElement) => [image.naturalWidth, image.complete]);
  await expect.poll(size).toEqual([40, true]);
  const red = await picture.getAttribute("src");
  await page.getByRole("button", { name: "Blue" }).click();
  await expect(picture).not.toHaveAttribute("src", red!);
  await expect(page.locator(".wv-image").nth(1)).toHaveCSS("width", "80px");
  await expect(page.locator(".wv-sprite > .is-image")).toHaveCSS("background-image", /^url\("data:image\/svg/);

  await page.getByRole("button", { name: "Elsewhere" }).click();
  await expect(picture).toHaveClass(/is-missing/);
  await expect(picture).not.toHaveAttribute("src");
  expect(requests.filter((url) => !url.startsWith("data:"))).toEqual(["http://app.test/"]);
});

test("the Playground, which has no file, shows an empty frame", async ({ page }) => {
  await openProgram(page, 'app "Images" room "r"\nview { image("cat.png", w: 60, h: 40) text("after") }');
  const { app } = client(page, "Alice");
  await expect(app.locator(".wv-image")).toHaveAttribute("title", "There is no image 'cat.png'");
  await expect(app.getByText("after")).toBeVisible();
});
