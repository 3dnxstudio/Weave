import { formatHLC } from "./hlc.js";
import type { CRDTNode, HLC, LWWRegisterState, RGAId, RGARun, RGATextState } from "./types.js";

/** One UTF-16 unit, as counted by text fields. Deleted ones stay as marks, without their content. */
interface Char {
  seq: number;
  site: string;
  /** Character it was typed after. */
  left: Char | null;
  value: string;
  deleted: boolean;
  next: Char | null;
}

const keyOf = (seq: number, site: string): string => `${seq}@${site}`;

/**
 * Characters that nobody typed here: the initial text has no author, and what a register held has the time
 * of its last write. In this order, the latest replaces the others.
 */
const isInherited = (site: string): boolean => site === "" || site.startsWith("=");
const inheritedSite = (clock: HLC): string => `=${formatHLC(clock)}`;

export interface TextEdit {
  delta: RGATextState;
  /** Identities of the inserted characters. */
  ids: string[];
  /** Characters deleted by the edit. Their values are not kept anywhere else. */
  removed: { ids: string[]; text: string };
}

/**
 * Collaborative text (RGA): each character has an identity and remembers the one it was typed after, so
 * concurrent edits merge character by character.
 *
 * Characters typed after the same one are ordered by decreasing `seq`, then `site`. As `seq` is always above
 * every other seen so far, a character comes after `left` in this order too, which makes it enough to skip
 * the greater ones when inserting. It also makes characters typed in a row consecutive, so that they are
 * stored and sent as a single run.
 */
export class RGAText implements CRDTNode<string, RGATextState> {
  readonly kind = "rga-text" as const;
  private first: Char | null = null;
  private readonly chars = new Map<string, Char>();
  /** Runs received before the character they follow. */
  private waiting: RGARun[] = [];
  private lastSeq = 0;
  /** Latest author of inherited characters. */
  private origin = "";
  private cache: { value: string; ids: string[] } | null = null;

  constructor(initial = "") {
    // The same on every peer, without any of them having typed it
    if (initial) this.integrate({ seq: 1, site: "", left: null, text: initial }, []);
  }

  value(): string {
    return this.visible().value;
  }

  /** Identities of the visible characters, one per UTF-16 unit of `value()`. */
  ids(): readonly string[] {
    return this.visible().ids;
  }

  state(): RGATextState {
    const runs: RGARun[] = [];
    let previous: Char | null = null;
    for (let char = this.first; char; char = char.next) {
      const run = runs[runs.length - 1];
      const continues =
        previous !== null &&
        char.left === previous &&
        char.site === previous.site &&
        char.seq === previous.seq + 1 &&
        char.deleted === previous.deleted;
      if (!run || !continues) runs.push(runOf(char));
      else if (char.deleted) run.deleted!++;
      else run.text += char.value;
      previous = char;
    }
    return { kind: "rga-text", runs: [...runs, ...this.waiting.map((run) => ({ ...run }))] };
  }

  /**
   * Removes characters and types `insert` after the character `after` (`null` for the start of the text).
   * Positions are given as identities, so they stay right even if the text has changed meanwhile.
   * `site` must be unique to the replica: two of them may not create the same identity.
   */
  edit(after: string | null, remove: readonly string[], insert: string, site: string): TextEdit | null {
    const runs: RGARun[] = [];
    const removed: TextEdit["removed"] = { ids: [], text: "" };
    for (const id of remove) {
      const char = this.chars.get(id);
      if (!char || char.deleted) continue;
      removed.ids.push(id);
      removed.text += char.value;
      char.deleted = true;
      char.value = "";
      const run = runs[runs.length - 1];
      const follows = run && run.site === char.site && run.seq + run.deleted! === char.seq && char.left?.seq === char.seq - 1 && char.left.site === char.site;
      if (follows) run.deleted!++;
      else runs.push(runOf(char));
    }

    const ids: string[] = [];
    if (insert) {
      runs.push(this.type(after === null ? null : this.known(after), insert, site, ids));
    }
    if (runs.length === 0) return null;
    this.cache = null;
    return { delta: { kind: "rga-text", runs }, ids, removed };
  }

  /**
   * Types deleted characters again, each one where it was, even if others have typed between them since.
   * `text` gives their values. The new characters are in the same order as the ones they replace.
   */
  retype(deleted: readonly string[], text: string, site: string): TextEdit | null {
    const runs: RGARun[] = [];
    const ids: string[] = [];
    for (let start = 0, end = 0; start < deleted.length; start = end) {
      let last = this.known(deleted[end++]!);
      // Neighbors go together. What separates the others may come back too, even if it is deleted for now
      while (end < deleted.length && last.next === this.known(deleted[end]!)) {
        last = last.next;
        end++;
      }
      runs.push(this.type(last, text.slice(start, end), site, ids));
    }
    if (runs.length === 0) return null;
    this.cache = null;
    return { delta: { kind: "rga-text", runs }, ids, removed: { ids: [], text: "" } };
  }

  private known(id: string): Char {
    const char = this.chars.get(id);
    if (!char) throw new Error("Cannot type after an unknown character.");
    return char;
  }

  /** Adds new characters after `left`, and their identities to `ids`. */
  private type(left: Char | null, text: string, site: string, ids: string[]): RGARun {
    const run: RGARun = { seq: this.lastSeq + 1, site, left: left && [left.seq, left.site], text };
    this.integrate(run, []);
    for (let i = 0; i < text.length; i++) ids.push(keyOf(run.seq + i, site));
    return run;
  }

  /** Same as `edit`, with a position in the visible text. */
  splice(index: number, deleteCount: number, insert: string, site: string): TextEdit | null {
    const ids = this.ids();
    const start = Math.max(0, Math.min(index, ids.length));
    return this.edit(start > 0 ? ids[start - 1]! : null, ids.slice(start, start + deleteCount), insert, site);
  }

  /**
   * Takes over the value of a register, for a field that was not a text when it was saved. Every peer gives its
   * characters the same identities, so they are there once. What was typed here since is kept.
   */
  inherit({ value, clock }: LWWRegisterState): boolean {
    if (clock.ts === 0) return false; // Its initial value, that nobody wrote
    const text = String(value ?? "");
    // An empty one still has to replace the earlier ones: it is sent as a deleted character
    const run: RGARun = { seq: 1, site: inheritedSite(clock), left: null, ...(text ? { text } : { deleted: 1 }) };
    return this.merge({ kind: "rga-text", runs: [run] });
  }

  /** True if there is nothing more here than the value of this register: nobody has typed nor deleted anything. */
  isCopyOf({ clock }: LWWRegisterState): boolean {
    const site = inheritedSite(clock);
    return this.origin === site && Array.from(this.chars.values()).every((char) => isInherited(char.site) && (char.site !== site || !char.deleted));
  }

  /** When the last page that typed here was opened, or 0. The only trace of time that a text has (see `textSite`). */
  lastSession(): number {
    let last = 0;
    for (const { site } of this.chars.values()) {
      if (!isInherited(site)) last = Math.max(last, parseInt(site.slice(site.lastIndexOf(".") + 1), 36) || 0);
    }
    return last;
  }

  merge(remote: RGATextState): boolean {
    const waitingBefore = this.waiting.length;
    let changed = false;
    let runs = [...remote.runs, ...this.waiting];
    for (;;) {
      const orphans: RGARun[] = [];
      let progress = false;
      for (const run of runs) progress = this.integrate(run, orphans) || progress;
      changed ||= progress;
      runs = orphans;
      if (!progress || orphans.length === 0) break;
    }
    const known = new Set<string>();
    this.waiting = runs.filter((run) => {
      const key = `${keyOf(run.seq, run.site)} ${run.text ?? run.deleted}`;
      return !known.has(key) && known.add(key);
    });
    if (changed) this.cache = null;
    return changed || this.waiting.length !== waitingBefore;
  }

  /** Adds or deletes the characters of a run. What cannot be placed yet goes to `orphans`. */
  private integrate(run: RGARun, orphans: RGARun[]): boolean {
    const length = run.text?.length ?? run.deleted ?? 0;
    if (isInherited(run.site) && run.site > this.origin) this.replaceInherited(run.site);
    const isGone = run.text === undefined || this.isOutdated(run.site);
    let left = run.left === null ? null : this.chars.get(keyOf(...run.left));
    let changed = false;
    for (let i = 0; i < length; i++) {
      const seq = run.seq + i;
      const key = keyOf(seq, run.site);
      let char = this.chars.get(key);
      if (!char) {
        if (left === undefined) {
          orphans.push(run); // Only possible for its first character: the others follow it
          return changed;
        }
        char = { seq, site: run.site, left, value: isGone ? "" : run.text![i]!, deleted: isGone, next: null };
        this.insertAfter(left, char);
        this.chars.set(key, char);
        this.lastSeq = Math.max(this.lastSeq, seq);
        changed = true;
      } else if (isGone && !char.deleted) {
        char.deleted = true;
        char.value = "";
        changed = true;
      }
      left = char;
    }
    return changed;
  }

  private isOutdated(site: string): boolean {
    return isInherited(site) && site < this.origin;
  }

  private replaceInherited(origin: string): void {
    this.origin = origin;
    this.cache = null;
    for (const char of this.chars.values()) {
      if (!this.isOutdated(char.site)) continue;
      char.deleted = true;
      char.value = "";
    }
  }

  private insertAfter(left: Char | null, char: Char): void {
    let previous = left;
    let next = left ? left.next : this.first;
    while (next && (next.seq > char.seq || (next.seq === char.seq && next.site > char.site))) {
      previous = next;
      next = next.next;
    }
    char.next = next;
    if (previous) previous.next = char;
    else this.first = char;
  }

  private visible(): { value: string; ids: string[] } {
    if (!this.cache) {
      const values: string[] = [];
      const ids: string[] = [];
      for (let char = this.first; char; char = char.next) {
        if (char.deleted) continue;
        values.push(char.value);
        ids.push(keyOf(char.seq, char.site));
      }
      this.cache = { value: values.join(""), ids };
    }
    return this.cache;
  }
}

function runOf(char: Char): RGARun {
  const left: RGAId | null = char.left && [char.left.seq, char.left.site];
  const { seq, site } = char;
  return char.deleted ? { seq, site, left, deleted: 1 } : { seq, site, left, text: char.value };
}

export interface TextDiff {
  index: number;
  removed: number;
  inserted: string;
}

const isHighSurrogate = (unit: string | undefined): boolean => unit !== undefined && unit >= "\uD800" && unit <= "\uDBFF";
const isLowSurrogate = (unit: string | undefined): boolean => unit !== undefined && unit >= "\uDC00" && unit <= "\uDFFF";

/**
 * Single replacement turning `before` into `after`. `caret` is the position of the caret in `after`: what
 * follows it has not changed, which tells apart the places where the same letter could have been typed.
 * Never cuts a character made of two UTF-16 units, such as an emoji.
 */
export function diffText(before: string, after: string, caret = after.length): TextDiff {
  const shortest = Math.min(before.length, after.length);
  const sameEnd = (n: number): boolean => before[before.length - 1 - n] === after[after.length - 1 - n];

  let suffix = 0;
  while (suffix < Math.min(shortest, after.length - caret) && sameEnd(suffix)) suffix++;
  let prefix = 0;
  while (prefix < shortest - suffix && before[prefix] === after[prefix]) prefix++;
  while (suffix < shortest - prefix && sameEnd(suffix)) suffix++;

  const splitsAt = (text: string, at: number): boolean => isHighSurrogate(text[at - 1]) && isLowSurrogate(text[at]);
  if (splitsAt(before, prefix) || splitsAt(after, prefix)) prefix--;
  if (splitsAt(before, before.length - suffix) || splitsAt(after, after.length - suffix)) suffix--;

  return {
    index: prefix,
    removed: before.length - suffix - prefix,
    inserted: after.slice(prefix, after.length - suffix)
  };
}
