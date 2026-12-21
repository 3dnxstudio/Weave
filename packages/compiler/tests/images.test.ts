import { describe, expect, it } from "vitest";
import { compile, isImageName } from "../src/index.js";

describe("image", () => {
  it("shows a file of the program, whose name can come from anywhere in it", () => {
    const { diagnostics, images, code } = compile(`shared cards = [{ picture: "king.svg" }]
local open = "back.png"
view {
  image("cat.png", w: 40, h: 30, label: "A cat", on click: open = "front.webp")
  for card in cards { image(card.picture) }
  image(open)
  text("Not a file: cat.txt")
  stage { sprite(x: 1, y: 2, image: "ship.png") }
}`);
    expect(diagnostics).toEqual([]);
    expect(images.map(({ name, isRequired }) => [name, isRequired])).toEqual([
      ["king.svg", false],
      ["back.png", false],
      ["cat.png", true],
      ["front.webp", false],
      ["ship.png", true]
    ]);
    expect(code).toContain('rt.bindImage(app, image_1, () => "cat.png");');
    expect(code).toContain("rt.bindBox(app, image_1, () => ({ w: 40, h: 30 }));");
  });

  it("never leaves the folder of the program", () => {
    for (const name of ["cat.png", "a/b/cat.PNG", "my cat.jpeg", "été.webp"]) expect(isImageName(name), name).toBe(true);
    const wrong = ["https://x.test/cat.png", "//x.test/cat.png", "/cat.png", "../cat.png", "a/../../cat.png", "./cat.png", "C:/cat.png", "a\\cat.png", "data:image/png", "cat", "cat.html", ".png/", "", "a//b.png"];
    for (const name of wrong) {
      expect(isImageName(name), name).toBe(false);
      expect(compile(`view { image(${JSON.stringify(name)}) }`).diagnostics.map(({ code }) => code), name).toEqual(["E012"]);
    }
  });

  it("needs a name, and only accepts what it can do", () => {
    const codes = (view: string) => compile(`view { ${view} }`).diagnostics.map(({ code }) => code);
    expect(codes("image()")).toEqual(["E008"]);
    expect(codes("image(12)")).toEqual(["E012"]);
    expect(codes('image("a.png", src: "b.png")')).toEqual(["E008"]);
    expect(codes('image("a.png", onerror: "b")')).toEqual(["E008"]);
    expect(compile('view { image("a.png") }\nstyle { image { border-radius: 8px; } }').diagnostics).toEqual([]);
  });
});
