import { describe, expect, it } from "vitest";
import { dropIndex, initials, onEvent } from "../src/index.js";

describe("dropIndex", () => {
  /** Drops `dragged` between two visible neighbors, then applies the index the way `move` does. */
  const drop = (list: string, dragged: string, previous: string | null, next: string | null): string => {
    const ids = [...list];
    const index = dropIndex(ids, dragged, previous, next);
    const result = ids.filter((id) => id !== dragged);
    result.splice(index, 0, dragged);
    return result.join("");
  };

  it("lands next to the visible neighbors, whatever the filter hides between them", () => {
    // Only the uppercase letters are in the column
    expect(drop("AxBycC", "C", "A", "B")).toBe("AxCByc");
    expect(drop("AxByCz", "A", "B", "C")).toBe("xByACz");
    expect(drop("AxByCz", "A", "C", null)).toBe("xByCAz");
    expect(drop("xAyB", "B", null, "A")).toBe("xBAy");
  });

  it("puts an item exactly where it is dropped in a full list", () => {
    const list = "abcde";
    for (const dragged of list) {
      const others = [...list].filter((id) => id !== dragged);
      for (let i = 0; i <= others.length; i++) {
        const expected = [...others];
        expected.splice(i, 0, dragged);
        expect(drop(list, dragged, others[i - 1] ?? null, others[i] ?? null)).toBe(expected.join(""));
      }
    }
  });

  it("keeps the place of an item dropped in an empty column", () => {
    expect(drop("abc", "b", null, null)).toBe("abc");
  });

  it("gives an insertion index for an item coming from another list", () => {
    expect(dropIndex(["a", "b"], null, "a", "b")).toBe(1);
    expect(dropIndex(["a", "b"], null, "b", null)).toBe(2);
    expect(dropIndex([], null, null, null)).toBe(0);
  });

  it("falls back on the other neighbor when one has just been removed", () => {
    expect(dropIndex(["a", "b", "c"], "c", "a", "gone")).toBe(1);
    expect(dropIndex(["a", "b", "c"], "c", "gone", "b")).toBe(1);
  });
});

it.each([
  ["Alice", "A"],
  ["alice martin", "AM"],
  ["  Jean  Claude  Dus ", "JD"],
  ["élodie", "É"],
  ["\u{1F600} team", "\u{1F600}T"],
  ["", ""]
])("initials of '%s'", (name, expected) => {
  expect(initials(name)).toBe(expected);
});

describe("clicks inside a clickable card", () => {
  const FIELDS = "input, textarea, select";
  const app = { asOneStep: (fn: () => void) => fn() } as WeaveAppInstance;
  /** Minimal element: the event is given to each listener from the inside out, as the DOM does. */
  const element = () => {
    const listeners: Array<(raw: unknown) => void> = [];
    const el = {
      addEventListener: (_: string, fn: (raw: unknown) => void) => listeners.push(fn),
      getBoundingClientRect: () => ({ left: 0, top: 0 })
    } as unknown as HTMLElement;
    return { el, fire: (raw: object) => listeners.forEach((fn) => fn(raw)) };
  };

  it("count for the innermost handler only", () => {
    const card = element();
    const button = element();
    const calls: string[] = [];
    onEvent(app, card.el, "click", () => calls.push("card"));
    onEvent(app, button.el, "click", () => calls.push("button"));

    const onButton = { target: null };
    button.fire(onButton);
    card.fire(onButton);
    expect(calls).toEqual(["button"]);
    card.fire({ target: null });
    expect(calls).toEqual(["button", "card"]);
  });

  it("do not count for the card when they land in a field", () => {
    const card = element();
    const calls: string[] = [];
    onEvent(app, card.el, "dblclick", () => calls.push("card"));
    const field = { closest: (selector: string) => (selector === FIELDS ? field : null) };
    card.fire({ target: field });
    expect(calls).toEqual([]);
  });
});
