import { diffText } from "@weave/crdt";
import type { WeaveAppInstance } from "./types.js";

/**
 * New position of a caret after the text changed. It stays after the character that preceded it, or the
 * closest one before it that still exists.
 */
export function moveCaret(index: number, before: readonly string[], after: readonly string[]): number {
  const positions = new Map(after.map((id, i) => [id, i]));
  for (let i = Math.min(index, before.length) - 1; i >= 0; i--) {
    const position = positions.get(before[i]!);
    if (position !== undefined) return position + 1;
  }
  return 0;
}

/** Fields whose content is edited by others too: the browser alone cannot undo what is typed in them. */
const sharedFields = new WeakSet<EventTarget>();

/**
 * Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y (with Cmd on a Mac) for an app that offers `undo()` or `redo()`. Other fields
 * keep the undo of the browser while someone types in them.
 */
export function bindUndoKeys(app: WeaveAppInstance): void {
  const onKey = (event: KeyboardEvent): void => {
    const key = event.key.toLowerCase();
    if (!(event.ctrlKey || event.metaKey) || event.altKey || (key !== "z" && key !== "y")) return;
    const { target } = event;
    if (target instanceof Element && target.matches("input, textarea") && !sharedFields.has(target)) return;
    event.preventDefault();
    if (key === "y" || event.shiftKey) app.redo();
    else app.undo();
  };
  document.addEventListener("keydown", onKey);
  app.onDispose(() => document.removeEventListener("keydown", onKey));
}

/** Binds an `input` or a `textarea` to a `shared` variable declared with `@text`. */
export function bindSharedText(app: WeaveAppInstance, el: HTMLElement, name: string): void {
  const field = el as HTMLInputElement | HTMLTextAreaElement;
  // What the field shows. It may be late on the text while a character is being composed.
  let shown = "";
  let ids: readonly string[] = [];
  let composing = false;
  sharedFields.add(field);

  const sendInput = (): void => {
    const { index, removed, inserted } = diffText(shown, field.value, field.selectionEnd ?? undefined);
    if (removed === 0 && inserted === "") return;
    const after = index > 0 ? ids[index - 1]! : null;
    const gone = ids.slice(index, index + removed);
    // Known before the edit, as it refreshes the view
    const [head, tail] = [ids.slice(0, index), ids.slice(index + removed)];
    shown = field.value;
    app.editText(name, after, gone, inserted, (added) => {
      ids = [...head, ...added, ...tail];
    });
  };

  const show = (): void => {
    // Changing the field now would break what is being composed (accents, Japanese, phone keyboards)
    if (composing) return;
    const text = app.doc.getText(name);
    const next = text.value();
    const nextIds = text.ids();
    if (field.value !== next) {
      const { selectionStart, selectionEnd, selectionDirection, scrollTop } = field;
      const isFocused = document.activeElement === field;
      field.value = next;
      if (isFocused && selectionStart !== null && selectionEnd !== null) {
        field.setSelectionRange(
          moveCaret(selectionStart, ids, nextIds),
          moveCaret(selectionEnd, ids, nextIds),
          selectionDirection ?? undefined
        );
        field.scrollTop = scrollTop;
      }
    }
    shown = next;
    ids = nextIds;
  };

  field.addEventListener("input", sendInput);
  field.addEventListener("compositionstart", () => {
    composing = true;
  });
  field.addEventListener("compositionend", () => {
    composing = false;
    sendInput(); // Some browsers only send the last input event afterwards
    show();
  });
  app.effect(show);
}
