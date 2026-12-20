import { describe, expect, it } from "vitest";
import { arrowPaths, cameraFrom, followGrip, gridStep, gripOf, isMouseWheel, zoomAt, type Camera } from "../src/board.js";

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
