import { describe, expect, it } from "vitest";
import { compile } from "@weave/compiler";
import { WeaveDoc, type CRDTMapState, type WireMessage } from "@weave/crdt";
import { guideText, nextStep, type GuideEvent, type GuideStep } from "../src/guide.js";
import { highlight, underline } from "../src/highlight.js";
import { PlaygroundNetwork, type Transit } from "../src/network-sim.js";
import { seedState } from "../src/seed.js";
import { TEMPLATES } from "../src/templates.js";

/** Text a browser would show for HTML made of spans only. Fails if any other tag is present. */
function textOf(html: string): string {
  const text = html.replace(/<span class="hl-[a-z]+">|<\/span>/g, "");
  expect(text).not.toMatch(/[<>"]/);
  return text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&");
}

describe("colored source", () => {
  it.each([
    ...TEMPLATES.map((t) => t.source),
    'shared a = "x // y"\n// é <b>&amp;</b>\n/* never closed',
    'text("a ${b.c + 1} d") "unterminated // <img src=x onerror=alert(1)>',
    '<script>alert("1")</script> # $ \u{1F600} `${x}`',
    "",
    "\n\n  \t"
  ])("shows exactly the source, and never lets its markup through (%#)", (source) => {
    expect(textOf(highlight(source))).toBe(source);
    expect(textOf(underline(source, compile(source).diagnostics))).toBe(source);
  });

  it("colors state by scope wherever it is used", () => {
    const html = highlight(
      `shared notes = []\nlocal draft = ""\npresence cursor = { x: 0 }\nview { if draft { text(notes.count) } for p in peers { text(p.draft) } }`
    );
    const marked = (name: string) => [...html.matchAll(new RegExp(`hl-${name}">([^<]+)<`, "g"))].map((m) => m[1]);
    expect(marked("shared")).toEqual(["shared", "notes", "notes"]);
    expect(marked("local")).toEqual(["local", "draft", "draft"]); // not the `draft` field of `p`
    expect(marked("presence")).toEqual(["presence", "cursor", "peers"]);
    expect(marked("tag")).toEqual(["text", "text"]);
  });

  it("marks the code targeted by a diagnostic", () => {
    const source = `shared n = 0\naction go() { me = 1 }\nview { text(n) }`;
    expect(underline(source, compile(source).diagnostics)).toContain(`<span class="hl-error">me = 1</span>`);
  });
});

describe("guide", () => {
  const follow = (...events: GuideEvent[]): GuideStep =>
    events.reduce<GuideStep>(nextStep, { kind: "edit" });

  it("follows the offline scenario", () => {
    expect(follow("delivered").kind).toBe("cut");
    expect(follow("delivered", "went-offline")).toEqual({ kind: "apart", waiting: 0 });
    expect(follow("went-offline", "changed-offline", "changed-offline")).toEqual({ kind: "apart", waiting: 2 });
    expect(follow("went-offline", "changed-offline", "all-online").kind).toBe("merged");
  });

  it("does not announce a merge when nothing changed, or after the clients restarted", () => {
    expect(follow("went-offline", "all-online").kind).toBe("cut");
    expect(follow("went-offline", "changed-offline", "restart").kind).toBe("cut");
    expect(follow("went-offline", "changed-offline", "all-online", "reset").kind).toBe("edit");
  });

  it("agrees the number of changes", () => {
    expect(guideText({ kind: "apart", waiting: 1 }).title).toBe("1 change made offline.");
    expect(guideText({ kind: "apart", waiting: 2 }).title).toBe("2 changes made offline.");
  });
});

describe("content of the examples", () => {
  const seeded = TEMPLATES.filter((t) => t.seed);

  it.each(seeded)("$id starts with its content, and every field is declared", ({ source, seed }) => {
    const { schema } = compile(source);
    const doc = new WeaveDoc({ nodeId: "alice", room: "r", schema: schema.shared });
    doc.mergeState(JSON.parse(seedState(schema, "r", seed!)) as CRDTMapState);
    for (const [list, items] of Object.entries(seed!)) expect(doc.getList(list).value()).toEqual(items);
  });

  it("skips lists that the edited source no longer declares", () => {
    const { schema } = compile(`shared notes = 0\nview { text(notes) }`);
    const state = JSON.parse(seedState(schema, "r", { notes: [{ text: "a" }], gone: [{ a: 1 }] })) as CRDTMapState;
    expect(Object.keys(state.fields)).toEqual(["notes"]);
    expect(state.fields.notes).toMatchObject({ kind: "lww", value: 0 });
  });
});

it("PlaygroundNetwork tells when a message leaves, and when it cannot", () => {
  const net = new PlaygroundNetwork();
  const transits: Transit[] = [];
  net.onTransit((transit) => transits.push(transit));
  const [alice] = ["alice", "bob", "charlie"].map((id) => {
    const transport = net.createTransport(id);
    transport.connect("r", id);
    return transport;
  });
  const bye: WireMessage = { type: "PRESENCE_BYE", room: "r", from: "alice" };

  net.setOnline("charlie", false);
  alice!.send(bye);
  net.setOnline("alice", false);
  alice!.send(bye);
  expect(transits).toEqual([
    { from: "alice", type: "PRESENCE_BYE", recipients: [{ to: "bob", delayMs: 0 }] },
    { from: "alice", type: "PRESENCE_BYE", recipients: null }
  ]);
  net.destroy();
});
