import type { WeaveAppInstance } from "./types.js";

export interface OverlayOptions {
  kind: "modal" | "drawer";
  open: () => boolean;
  /** Runs when the user asks to close it. It stays open until `open` becomes false. */
  close: () => void;
  title?: () => unknown;
  render: () => DocumentFragment;
}

/**
 * Mounts a `modal` or a `drawer`. Its content only exists while it is open. The native <dialog> keeps the
 * focus inside, handles Escape, and gives the focus back to the page when it closes.
 */
export function mountOverlay(app: WeaveAppInstance, parent: Node, options: OverlayOptions): void {
  const anchor = document.createComment("wv-overlay");
  parent.appendChild(anchor);
  let dialog: HTMLDialogElement | null = null;
  let disposeContent: (() => void) | undefined;

  const show = (): void => {
    if (!dialog || dialog.open) return;
    // At the root of the app: a list moving its items in the DOM would close a dialog displayed in one
    const shell = anchor.parentElement?.closest(".wv-app");
    if (!shell) return;
    shell.appendChild(dialog);
    dialog.showModal();
    // Rather than its first field, which would open the keyboard of a phone. Browsers refuse it to a frame
    // nobody has used yet, such as a client of the Playground whose program starts with an open dialog.
    if (document.hasFocus()) dialog.focus();
  };

  const remove = (): void => {
    const closing = dialog;
    dialog = null; // First, so that its "close" event is not taken for a request of the user
    disposeContent?.();
    disposeContent = undefined;
    closing?.close();
    closing?.remove();
  };

  const create = (): HTMLDialogElement => {
    const el = document.createElement("dialog");
    el.className = `wv-${options.kind}`;
    el.tabIndex = -1;

    const body = document.createElement("div");
    body.className = "wv-overlay-body";
    const bar = document.createElement("div");
    bar.className = "wv-overlay-bar";
    const title = document.createElement("h2");
    title.className = "wv-title";
    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "wv-overlay-close";
    closeButton.setAttribute("aria-label", "Close");
    closeButton.textContent = "✕";
    closeButton.addEventListener("click", options.close);
    bar.append(title, closeButton);
    body.append(bar);
    el.append(body);

    disposeContent = app.createScope(() => {
      app.effect(() => {
        const text = String(options.title?.() ?? "");
        title.textContent = text;
        if (text) el.setAttribute("aria-label", text);
        else el.removeAttribute("aria-label");
      });
      body.append(options.render());
    });

    el.addEventListener("cancel", (event) => {
      event.preventDefault();
      options.close();
    });
    // Browsers may close a dialog despite preventDefault, for example on a second Escape
    el.addEventListener("close", () => {
      if (dialog !== el) return;
      options.close();
      if (dialog === el) el.showModal();
    });
    // The body covers the whole dialog, so the dialog itself is only hit through its backdrop. The press
    // must start there too: selecting text may end outside.
    let pressedOutside = false;
    el.addEventListener("pointerdown", (event) => {
      pressedOutside = event.target === el;
    });
    el.addEventListener("click", (event) => {
      if (pressedOutside && event.target === el) options.close();
    });
    return el;
  };

  app.effect(() => {
    const open = options.open();
    if (open === (dialog !== null)) return;
    if (!open) {
      remove();
      return;
    }
    dialog = create();
    // While the view is being built, it is not in the page yet
    if (anchor.isConnected) show();
    else queueMicrotask(show);
  });
  app.onDispose(remove);
}

/** Up to two initials: "Alice Martin" gives "AM". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const picked = words.length > 1 ? [words[0]!, words[words.length - 1]!] : words;
  return picked.map((word) => Array.from(word)[0]!.toLocaleUpperCase()).join("");
}

/** Shows the initials of a name, which stays available to the mouse and to screen readers. */
export function bindAvatar(app: WeaveAppInstance, el: HTMLElement, getter: () => unknown): void {
  el.setAttribute("role", "img");
  app.effect(() => {
    const name = String(getter() ?? "");
    el.textContent = initials(name);
    el.title = name;
    el.setAttribute("aria-label", name);
  });
}
