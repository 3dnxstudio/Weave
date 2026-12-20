import { describe, expect, it } from "vitest";
import { diffText, joinStates, RGAText, WeaveDoc, type RGATextState } from "../src/index.js";

/** Types `text` at `index`, as the replica `site`. */
const type = (doc: RGAText, site: string, index: number, text: string): RGATextState =>
  doc.splice(index, 0, text, site)!.delta;
const erase = (doc: RGAText, site: string, index: number, count: number): RGATextState =>
  doc.splice(index, count, "", site)!.delta;

describe("RGAText", () => {
  it("merges concurrent edits at different places", () => {
    const [a, b] = [new RGAText("Hello world"), new RGAText("Hello world")];
    const fromA = type(a, "a", 5, ", dear");
    const fromB = [erase(b, "b", 6, 5), type(b, "b", 6, "team")];
    a.merge(fromB[0]!);
    a.merge(fromB[1]!);
    b.merge(fromA);
    expect(a.value()).toBe("Hello, dear team");
    expect(b.value()).toBe(a.value());
    expect(b.state()).toEqual(a.state());
  });

  it("keeps words typed at the same place whole", () => {
    const [a, b] = [new RGAText("[]"), new RGAText("[]")];
    const fromA = [..."left"].map((ch, i) => type(a, "a", 1 + i, ch));
    const fromB = [..."right"].map((ch, i) => type(b, "b", 1 + i, ch));
    fromB.forEach((delta) => a.merge(delta));
    fromA.forEach((delta) => b.merge(delta));
    expect(a.value()).toBe(b.value());
    expect(["[leftright]", "[rightleft]"]).toContain(a.value());
  });

  it("keeps what others type inside a passage deleted meanwhile", () => {
    const [a, b] = [new RGAText("one two three"), new RGAText("one two three")];
    const fromA = erase(a, "a", 3, 4);
    const fromB = type(b, "b", 5, "X");
    a.merge(fromB);
    b.merge(fromA);
    expect(a.value()).toBe("oneX three");
    expect(b.value()).toBe(a.value());
  });

  it("converges whatever the order and the repetitions of the deltas", () => {
    const author = new RGAText("ab");
    const deltas = [type(author, "a", 1, "123"), type(author, "a", 3, "xy"), erase(author, "a", 2, 2), type(author, "a", 0, "!")];
    const permute = (list: RGATextState[]): RGATextState[][] =>
      list.length < 2 ? [list] : list.flatMap((item, i) => permute(list.toSpliced(i, 1)).map((rest) => [item, ...rest]));
    for (const order of permute(deltas)) {
      const replica = new RGAText("ab");
      for (const delta of [...order, ...order]) replica.merge(delta);
      expect(replica.state()).toEqual(author.state());
      const joined = new RGAText("ab");
      joined.merge(order.reduce(joinStates));
      expect(joined.state()).toEqual(author.state());
    }
  });

  it("holds a run received before what it follows, and passes it on", () => {
    const author = new RGAText();
    const first = type(author, "a", 0, "ab");
    const second = type(author, "a", 2, "cd");
    const late = new RGAText();
    expect(late.merge(second)).toBe(true);
    expect(late.merge(second)).toBe(false);
    expect(late.value()).toBe("");
    const other = new RGAText();
    other.merge(late.state());
    for (const replica of [late, other]) {
      replica.merge(first);
      expect(replica.value()).toBe("abcd");
      expect(replica.state()).toEqual(author.state());
    }
  });

  it("stores a sentence typed letter by letter as one run, and forgets deleted text", () => {
    const doc = new RGAText();
    [..."A whole sentence."].forEach((ch, i) => type(doc, "a", i, ch));
    expect(doc.state().runs).toEqual([{ seq: 1, site: "a", left: null, text: "A whole sentence." }]);
    erase(doc, "a", 1, 6);
    expect(doc.state().runs.map((run) => run.text ?? run.deleted)).toEqual(["A", 6, " sentence."]);
    expect(JSON.stringify(doc.state())).not.toContain("whole");
  });

  it("places an edit by identity, even if the text has changed meanwhile", () => {
    const doc = new RGAText("abc");
    const [, b, c] = doc.ids();
    type(doc, "x", 0, "000");
    erase(doc, "x", 4, 1); // b
    doc.edit(b!, [c!], "Z", "a");
    expect(doc.value()).toBe("000aZ");
  });
});

describe("diffText", () => {
  const apply = (before: string, after: string, caret?: number): string => {
    const { index, removed, inserted } = diffText(before, after, caret);
    expect(before.slice(0, index) + inserted + before.slice(index + removed)).toBe(after);
    return `${index}-${removed}+${inserted}`;
  };

  it("finds the smallest replacement", () => {
    expect(apply("hello", "hello")).toBe("5-0+");
    expect(apply("hello", "help")).toBe("3-2+p");
    expect(apply("", "abc")).toBe("0-0+abc");
    expect(apply("abc", "")).toBe("0-3+");
  });

  it("uses the caret to find where a repeated letter was typed or deleted", () => {
    expect(apply("aaa", "aaaa", 1)).toBe("0-0+a");
    expect(apply("aaa", "aaaa", 3)).toBe("2-0+a");
    expect(apply("aaa", "aa", 0)).toBe("0-1+");
    expect(apply("aaa", "aa", 2)).toBe("2-1+");
  });

  it("never cuts an emoji in two", () => {
    expect(apply("a😀b", "a😁b")).toBe("1-2+😁"); // same first unit
    expect(apply("a😀b", "a🨀b")).toBe("1-2+🨀"); // same last unit
    expect(apply("😀", "😀😀", 2)).toBe("0-0+😀");
  });
});

describe("WeaveDoc text fields", () => {
  const open = (nodeId: string, start = 1000) => {
    let t = start;
    return new WeaveDoc({ nodeId, room: "r", schema: { body: { kind: "rga-text", initial: "Hi" } }, now: () => ++t });
  };

  it("edits, replaces and restores a text", () => {
    const doc = open("a");
    doc.textSplice("body", 2, 0, " there");
    doc.textReplace("body", "Hi everyone there");
    expect(doc.value()).toEqual({ body: "Hi everyone there" });
    const restored = open("b");
    restored.mergeState(JSON.parse(JSON.stringify(doc.state())));
    expect(restored.state()).toEqual(doc.state());
    expect(doc.textReplace("body", "Hi everyone there")).toBe(false);
  });

  it("does not reuse the identities of an earlier session of the same peer", () => {
    const before = open("a", 1000);
    before.textSplice("body", 2, 0, "1");
    const after = open("a", 2000); // the same peer, reopened without its data
    after.textSplice("body", 2, 0, "2");
    const other = open("b");
    other.mergeState(before.state());
    other.mergeState(after.state());
    expect([...(other.value().body as string)].sort().join("")).toBe("12Hi");
  });
});
