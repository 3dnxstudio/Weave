import { describe, expect, it } from "vitest";
import { cameraFrom, followGrip, gridStep, gripOf, isMouseWheel, zoomAt, type Camera } from "../src/board.js";
import { arrowPaths, boundsOf, dragSides, lineEnds, overlaps, resizeItem, type Box } from "../src/shapes.js";

/** The point of the board shown at this place, in pixels from the center of the viewport. */
const under = (camera: Camera, at: { x: number; y: number }) => ({
  x: camera.x + at.x / camera.zoom,
  y: camera.y + at.y / camera.zoom
});

describe("the camera", () => {
  it("is always usable, whatever the program or another peer gives", () => {
    const start = { x: 0, y: 0, zoom: 1 };
    expect(cameraFrom(undefined)).toEqual(start);
    expect(cameraFrom(null)).toEqual(start);
    expect(cameraFrom("zoom")).toEqual(start);
    expect(cameraFrom({ x: 5, zoom: null })).toEqual({ x: 5, y: 0, zoom: 1 });
    expect(cameraFrom({ x: NaN, y: "12", zoom: Infinity })).toEqual({ x: 0, y: 12, zoom: 1 });
    expect([cameraFrom({ zoom: 0 }).zoom, cameraFrom({ zoom: -3 }).zoom, cameraFrom({ zoom: 99 }).zoom]).toEqual([0.1, 0.1, 8]);
  });

  it("zooms around a point, which stays where it is, even at the limits", () => {
    const camera = { x: 40, y: -10, zoom: 0.5 };
    const at = { x: 130, y: -75 };
    for (const zoom of [0.2, 1, 3, 50, 0]) {
      const next = zoomAt(camera, at, zoom);
      expect(next.zoom).toBe(Math.max(0.1, Math.min(8, zoom)));
      expect(under(next, at).x).toBeCloseTo(under(camera, at).x);
      expect(under(next, at).y).toBeCloseTo(under(camera, at).y);
    }
  });

  it("keeps under two fingers what was there", () => {
    const camera = { x: 7, y: 3, zoom: 1.5 };
    const before = [{ x: -50, y: 20 }, { x: 70, y: -40 }];
    const after = [{ x: -90, y: 50 }, { x: 150, y: -70 }]; // Twice as far, and moved
    const next = followGrip(camera, gripOf(before), gripOf(after));
    expect(next.zoom).toBeCloseTo(3);
    for (const [i, finger] of before.entries()) {
      expect(under(next, after[i]!).x).toBeCloseTo(under(camera, finger).x);
      expect(under(next, after[i]!).y).toBeCloseTo(under(camera, finger).y);
    }
  });

  it("only moves with a single finger, and survives two at the same place", () => {
    const camera = { x: 0, y: 0, zoom: 2 };
    expect(followGrip(camera, gripOf([{ x: 10, y: 10 }]), gripOf([{ x: 30, y: 0 }]))).toEqual({ x: -10, y: 5, zoom: 2 });
    const same = gripOf([{ x: 4, y: 4 }, { x: 4, y: 4 }]);
    expect(followGrip(camera, same, same)).toEqual(camera);
  });
});

it("the dots of the background keep the same spacing on the screen", () => {
  for (let zoom = 0.1; zoom <= 8; zoom += 0.07) {
    const step = gridStep(zoom);
    expect(step).toBeGreaterThanOrEqual(18);
    expect(step).toBeLessThan(36);
    expect(Number.isInteger(Math.log2(step / (24 * zoom)))).toBe(true);
  }
});

it("a mouse wheel zooms, and two fingers on a trackpad move the board", () => {
  const wheel = (deltaX: number, deltaY: number, deltaMode = 0) => isMouseWheel({ deltaX, deltaY, deltaMode });
  expect([wheel(0, 120), wheel(0, -100), wheel(0, 3, 1)]).toEqual([true, true, true]);
  expect([wheel(0, 4), wheel(-12, 60), wheel(0, -1.5)]).toEqual([false, false, false]);
});

describe("an arrow", () => {
  it("ends exactly where it points, with a head as wide on both sides", () => {
    expect(arrowPaths(100, 0, 2)).toEqual({ line: "M0 0L90.4 0", head: "M100 0L88 5.4L88 -5.4Z" });
    expect(arrowPaths(0, -50, 2).head).toMatch(/^M0 -50L/);
  });

  it("is never longer than asked, and shows nothing without a length", () => {
    expect(arrowPaths(5, 0, 2)).toEqual({ line: "M0 0L1 0", head: "M5 0L0 2.25L0 -2.25Z" });
    expect(arrowPaths(0, 0, 2)).toEqual({ line: "", head: "" });
  });
});

const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });

describe("places on a board", () => {
  it("overlap as soon as they touch, whatever the direction they were drawn in", () => {
    const shape = box(0, 0, 100, 50);
    expect(overlaps(shape, box(90, 40, 100, 100))).toBe(true);
    expect(overlaps(shape, box(120, 70, -30, -30))).toBe(true);
    expect(overlaps(shape, box(100, 0, 10, 10))).toBe(true);
    expect(overlaps(shape, box(101, 0, 10, 10))).toBe(false);
    expect(overlaps(shape, box(0, -20, 100, 10))).toBe(false);
    expect([overlaps(shape, null), overlaps(undefined, shape)]).toEqual([false, false]);
  });

  it("are held by the smallest frame", () => {
    expect(boundsOf([box(10, 10, 20, 20), box(50, 0, -70, 5), box(0, 90, 0, -30)])).toEqual(box(-20, 0, 70, 90));
    expect(boundsOf([])).toBeUndefined();
  });
});

describe("resizing", () => {
  const start = box(0, 0, 100, 50);

  it("moves the sides that are dragged, and no other", () => {
    expect(dragSides(start, "se", 10, 5)).toEqual(box(0, 0, 110, 55));
    expect(dragSides(start, "nw", 10, 5)).toEqual(box(10, 5, 90, 45));
    expect(dragSides(start, "e", 10, 5)).toEqual(box(0, 0, 110, 50));
    expect(dragSides(start, "n", 10, 5)).toEqual(box(0, 5, 100, 45));
  });

  it("keeps the items in proportion", () => {
    const to = box(0, 0, 200, 50);
    expect(resizeItem(box(50, 10, 20, 20), start, to)).toEqual(box(100, 10, 40, 20));
    expect(resizeItem(box(100, 50, -100, -50), start, to)).toEqual(box(200, 50, -200, -50));
  });

  it("turns them over past the opposite side, and can come back", () => {
    const to = dragSides(start, "e", -160, 0);
    const turned = resizeItem(box(50, 0, 50, 50), start, to);
    expect(turned).toEqual(box(-30, 0, -30, 50));
    expect(boundsOf([turned])).toEqual(box(-60, 0, 30, 50));
  });

  it("gives a size to a flat line", () => {
    const line = box(20, 0, 0, 80);
    expect(resizeItem(line, line, dragSides(line, "ne", 35, -10))).toEqual(box(20, -10, 35, 90));
    expect(resizeItem(line, line, dragSides(line, "s", 35, 20))).toEqual(box(20, 0, 0, 100));
  });
});

describe("a line attached to shapes", () => {
  const [left, right] = [box(0, 0, 100, 50), box(300, 10, 100, 50)];

  it("goes from the closest side of one to the closest side of the other", () => {
    expect(lineEnds({ from: left, to: right })).toEqual([{ x: 105, y: 25 }, { x: 295, y: 35 }]);
    expect(lineEnds({ from: right, to: left })).toEqual([{ x: 295, y: 35 }, { x: 105, y: 25 }]);
    expect(lineEnds({ from: left, to: box(0, 200, 100, 50) })).toEqual([{ x: 50, y: 55 }, { x: 50, y: 195 }]);
  });

  it("falls back to its coordinates for a shape that is gone", () => {
    const line = { x1: 1, y1: 2, x2: 400, y2: 25 };
    expect(lineEnds({ ...line, from: undefined, to: undefined })).toEqual([{ x: 1, y: 2 }, { x: 400, y: 25 }]);
    expect(lineEnds({ ...line, from: left, to: null })).toEqual([{ x: 105, y: 25 }, { x: 400, y: 25 }]);
  });
});
