import type { WeaveDoc } from "./doc.js";
import { formatHLC } from "./hlc.js";
import type { HLC } from "./types.js";

/** A register or a counter: a field of the document, of a root object, or of an item of a root list. */
export type FieldPath = [field: string] | [object: string, field: string] | [list: string, itemId: string, field: string];

/** What a register held, and since when. The time tells whether someone has written it since. */
export interface Version<T = unknown> {
  value: T;
  clock: HLC;
}

/** A write made here, with what is needed to take it back. */
export type LocalChange =
  | { kind: "set"; path: FieldPath; before: Version; after: Version }
  | { kind: "add"; path: FieldPath; amount: number }
  | { kind: "insert"; list: string; id: string }
  | { kind: "remove"; list: string; id: string; at: HLC }
  | { kind: "move"; list: string; id: string; before: Version<string>; after: Version<string> }
  | { kind: "text"; field: string; inserted: readonly string[]; removed: { ids: readonly string[]; text: string } };

/** Receives every write made here. What happens between `begin` and `end` belongs together. */
export interface ChangeRecorder {
  record(change: LocalChange): void;
  begin(): void;
  end(): void;
}

export interface UndoManagerOptions {
  /** Number of steps kept (default: 100). */
  limit?: number;
  /** Writes to the same field or text closer than this are a single step, like typing (default: 500 ms). */
  mergeMs?: number;
  now?: () => number;
}

interface Step {
  changes: LocalChange[];
  /** Last write to each thing it changes. */
  last: Map<string, LocalChange>;
  /** Time of its last write. */
  at: number;
  /** What made it, for a step made in several times: a drag is one step, however long it lasts. */
  gesture?: object;
}

const emptyStep = (): Step => ({ changes: [], last: new Map(), at: -Infinity });

/**
 * Undoes and redoes the writes made here, and only them. Undoing is a new write like any other: counters get
 * the opposite amount, removed items come back with what others did to them meanwhile, and a value that
 * somebody else has overwritten is left alone.
 */
export class UndoManager implements ChangeRecorder {
  private readonly doc: WeaveDoc;
  private readonly limit: number;
  private readonly mergeMs: number;
  private readonly now: () => number;
  private undoSteps: Step[] = [];
  private redoSteps: Step[] = [];
  /** Writes of the group in progress. */
  private group = emptyStep();
  private depth = 0;
  /** Collects the writes made by an undo or a redo, which are the way back. */
  private reverting: Step | null = null;
  /**
   * An undo writes an earlier value again, as a new version. Earlier steps know it under its former name:
   * this gives the new one. Same thing for the characters of a text.
   */
  private readonly renamed = new Map<string, string>();

  constructor(doc: WeaveDoc, options: UndoManagerOptions = {}) {
    this.doc = doc;
    this.limit = options.limit ?? 100;
    this.mergeMs = options.mergeMs ?? 500;
    this.now = options.now ?? (() => Date.now());
    doc.attachRecorder(this);
  }

  /** Takes back the last step that still has an effect. Returns false if there is none. */
  undo(): boolean {
    return this.revertLast(this.undoSteps, this.redoSteps);
  }

  /** Makes again the last step undone, unless something else was written since. */
  redo(): boolean {
    return this.revertLast(this.redoSteps, this.undoSteps);
  }

  /**
   * Makes a single step of everything written by `fn`. Given the same `gesture` again, such as a drag that
   * goes on, it completes the step instead of adding another one.
   */
  asOneStep<T>(fn: () => T, gesture?: object): T {
    this.begin();
    if (gesture) this.group.gesture = gesture;
    try {
      return fn();
    } finally {
      this.end();
    }
  }

  begin(): void {
    this.depth++;
  }

  end(): void {
    if (--this.depth === 0) this.closeGroup();
  }

  record(change: LocalChange): void {
    if ((change.kind === "set" || change.kind === "move") && Object.is(change.before.value, change.after.value)) {
      const at = targetOf(change);
      this.renamed.set(versionKey(at, change.before.clock), versionKey(at, change.after.clock));
      return;
    }
    this.append(this.reverting ?? this.group, change);
    if (this.depth === 0 && !this.reverting) this.closeGroup();
  }

  private closeGroup(): void {
    const step = this.group;
    this.group = emptyStep();
    if (step.changes.length === 0) return;
    this.redoSteps = [];
    step.at = this.now();
    const previous = this.undoSteps.at(-1);
    const isSame = previous?.gesture === step.gesture;
    const goesOn = step.gesture !== undefined || (previous && step.at - previous.at < this.mergeMs && continues(previous, step));
    if (previous && isSame && goesOn) {
      for (const change of step.changes) this.append(previous, change);
      previous.at = step.at;
      return;
    }
    this.undoSteps.push(step);
    if (this.undoSteps.length > this.limit) this.undoSteps.shift();
  }

  /** Adds a write to a step. Writing the same field again only changes where the step ends up. */
  private append(step: Step, change: LocalChange): void {
    const target = targetOf(change);
    const previous = step.last.get(target);
    if (
      change.kind === "set" &&
      previous?.kind === "set" &&
      this.isSame(target, previous.after.clock, change.before.clock)
    ) {
      previous.after = change.after;
      return;
    }
    step.changes.push(change);
    step.last.set(target, change);
  }

  private revertLast(from: Step[], to: Step[]): boolean {
    this.closeGroup(); // Called in the middle of a group: what precedes is a step of its own
    for (let step = from.pop(); step; step = from.pop()) {
      const { changes } = step;
      const wayBack = emptyStep();
      this.reverting = wayBack;
      try {
        this.doc.batch(() => {
          for (const change of changes.reverse()) this.revert(change);
        });
      } finally {
        this.reverting = null;
      }
      if (wayBack.changes.length > 0) to.push(wayBack);
      if (wayBack.changes.some((change) => this.isVisible(change))) return true;
      // Others have made this step pointless: goes on with the one before
    }
    return false;
  }

  /** False for a write to an item that is deleted. It still matters, as the item may be restored. */
  private isVisible(change: LocalChange): boolean {
    if (!("path" in change) || change.path.length !== 3) return true;
    return this.doc.getList(change.path[0]).has(change.path[1]);
  }

  /** Takes back one write, unless somebody else has changed the same thing since. */
  private revert(change: LocalChange): void {
    const { doc } = this;
    switch (change.kind) {
      case "set":
        this.revertVersion(change, () => doc.fieldVersion(change.path), (value) => doc.setField(change.path, value));
        return;
      case "move":
        this.revertVersion(
          change,
          () => doc.listPosition(change.list, change.id),
          (key) => doc.listSetPosition(change.list, change.id, key)
        );
        return;
      case "add":
        doc.addToField(change.path, -change.amount);
        return;
      case "insert":
        doc.listRemove(change.list, change.id);
        return;
      case "remove":
        doc.listRestore(change.list, change.id, change.at);
        return;
      case "text": {
        const { field, inserted, removed } = change;
        const prefix = `${targetOf(change)} `;
        doc.textEdit(field, null, inserted.map((id) => this.latest(prefix + id).slice(prefix.length)), "");
        doc.textRetype(field, removed.ids, removed.text).forEach((id, i) => {
          this.renamed.set(prefix + removed.ids[i]!, prefix + id);
        });
      }
    }
  }

  private revertVersion<T>(
    change: Extract<LocalChange, { before: Version }>,
    read: () => Version<T> | null,
    write: (value: T) => void
  ): void {
    const target = targetOf(change);
    const current = read();
    if (!current || !this.isSame(target, change.after.clock, current.clock)) return;
    if (!Object.is(current.value, change.before.value)) write(change.before.value as T);
    this.renamed.set(versionKey(target, change.before.clock), versionKey(target, read()!.clock));
  }

  private isSame(target: string, a: HLC, b: HLC): boolean {
    return this.latest(versionKey(target, a)) === this.latest(versionKey(target, b));
  }

  private latest(key: string): string {
    for (let next = this.renamed.get(key); next !== undefined; next = this.renamed.get(key)) key = next;
    return key;
  }
}

const versionKey = (target: string, clock: HLC): string => `${target} ${formatHLC(clock)}`;

/** What a write changes. */
function targetOf(change: LocalChange): string {
  switch (change.kind) {
    case "set":
    case "add":
      return JSON.stringify(change.path);
    case "text":
      return JSON.stringify([change.field]);
    default:
      return JSON.stringify({ position: [change.list, change.id] });
  }
}

/** True when `next` goes on with the typing, or the dragging, of `step`. */
function continues(step: Step, next: Step): boolean {
  const isTyping = ({ last }: Step): boolean => Array.from(last.values()).every(({ kind }) => kind === "set" || kind === "text");
  return isTyping(step) && isTyping(next) && Array.from(next.last.keys()).every((target) => step.last.has(target));
}
