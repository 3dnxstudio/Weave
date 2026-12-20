/** Presses that already move something, and must not move the board around it. */
const claimedPresses = new WeakSet<Event>();

export const isClaimed = (event: Event): boolean => claimedPresses.has(event);

/** Fields and buttons keep their presses: they are there to be used, not dragged. */
export const isOnControl = (event: Event): boolean =>
  Boolean((event.target as Element | null)?.closest?.("input, textarea, select, button"));

/** Below this distance, in pixels, a press is a click. A finger is never quite still. */
export const slopOf = (event: PointerEvent): number => (event.pointerType === "touch" ? 8 : 3);

/**
 * Follows each press on `el` until it ends. `begin` gets the press, and returns what to do when it moves.
 * A press that has moved is not a click, neither on `el` nor on what is around it.
 */
export function followPresses(el: HTMLElement, begin: (event: PointerEvent) => (event: PointerEvent) => void): void {
  let press: { id: number; x: number; y: number; move: (event: PointerEvent) => void } | undefined;
  let hasMoved = false;

  el.addEventListener("pointerdown", (event) => {
    if (event.button > 0 || isOnControl(event)) return;
    claimedPresses.add(event);
    hasMoved = false;
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, move: begin(event) };
    el.setPointerCapture?.(event.pointerId);
  });
  el.addEventListener("pointermove", (event) => {
    if (!press || press.id !== event.pointerId) return;
    if (!hasMoved && Math.hypot(event.clientX - press.x, event.clientY - press.y) <= slopOf(event)) return;
    hasMoved = true;
    press.move(event);
  });
  const stop = (event: PointerEvent): void => {
    if (press?.id === event.pointerId) press = undefined;
  };
  el.addEventListener("pointerup", stop);
  el.addEventListener("pointercancel", stop);
  el.addEventListener("lostpointercapture", stop); // A second finger now zooms the board instead
  el.addEventListener(
    "click",
    (event) => {
      if (hasMoved) event.stopImmediatePropagation();
      hasMoved = false;
    },
    { capture: true }
  );
}
