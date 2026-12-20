import { randomBytes, randomUUID } from "node:crypto";
import type { Browser, Page, WebSocketRoute } from "@playwright/test";
import { expect, test } from "./helpers.js";
import { P2P_URL } from "./playwright.config.js";

interface Tab {
  page: Page;
  /** Everything exchanged with the relay. */
  traffic: string[];
  relay: { isDown: boolean; sockets: WebSocketRoute[] };
}

/** Opens a page in its own browser profile, behind a relay that can be taken down for it. */
async function open(browser: Browser, path: string, setup?: (page: Page) => Promise<unknown>): Promise<Tab> {
  const page = await (await browser.newContext()).newPage();
  const tab: Tab = { page, traffic: [], relay: { isDown: false, sockets: [] } };
  await page.routeWebSocket(/__weave_ws/, (socket) => {
    if (tab.relay.isDown) {
      void socket.close();
      return;
    }
    tab.relay.sockets.push(socket);
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      tab.traffic.push(String(message));
      server.send(message);
    });
    server.onMessage((message) => {
      tab.traffic.push(String(message));
      socket.send(message);
    });
  });
  await setup?.(page);
  await page.goto(P2P_URL + path);
  return tab;
}

async function addIdea({ page }: Tab, text: string): Promise<void> {
  await page.getByPlaceholder("Share an idea...").fill(text);
  await page.keyboard.press("Enter");
}

/** Waits until an idea goes from one to the other without any message on the relay. */
async function waitUntilDirect(from: Tab, to: Tab): Promise<void> {
  let attempt = 0;
  await expect(async () => {
    const before = from.traffic.length + to.traffic.length;
    const idea = `probe ${attempt++}`;
    await addIdea(from, idea);
    await expect(to.page.getByText(idea, { exact: true })).toBeVisible();
    expect(from.traffic.length + to.traffic.length).toBe(before);
  }).toPass({ timeout: 15_000 });
}

const closeAll = (...tabs: Tab[]) => Promise.all(tabs.map(({ page }) => page.context().close()));

test("two browsers talk directly, and go on when the relay is down", async ({ browser }) => {
  const room = `/?room=${randomUUID()}`;
  const alice = await open(browser, `${room}&name=Alice`);
  const bob = await open(browser, `${room}&name=Bob`);
  await waitUntilDirect(alice, bob);
  await waitUntilDirect(bob, alice);

  // Pointers too
  const sent = alice.traffic.length + bob.traffic.length;
  await alice.page.mouse.move(300, 200);
  await alice.page.mouse.move(320, 210);
  await expect(bob.page.locator(".wv-cursor", { hasText: "Alice" })).toBeVisible();
  expect(alice.traffic.length + bob.traffic.length).toBe(sent);

  for (const { relay } of [alice, bob]) {
    relay.isDown = true;
    for (const socket of relay.sockets) await socket.close();
  }
  await addIdea(alice, "Without any server");
  await expect(bob.page.getByText("Without any server")).toBeVisible();
  for (const { page } of [alice, bob]) await expect(page.getByText("● Online (2)")).toBeVisible();

  // Someone who can only reach the relay catches up when it is back
  const carol = await open(browser, `${room}&name=Carol`);
  await expect(carol.page.getByText("● Online (1)")).toBeVisible();
  alice.relay.isDown = bob.relay.isDown = false;
  await expect(carol.page.getByText("Without any server")).toBeVisible({ timeout: 15_000 });
  await expect(carol.page.getByText("● Online (3)")).toBeVisible();
  await closeAll(alice, bob, carol);
});

test("a reloaded page catches up, then is connected directly again", async ({ browser }) => {
  const room = `/?room=${randomUUID()}`;
  const [alice, bob] = [await open(browser, room), await open(browser, room)];
  await waitUntilDirect(alice, bob);
  await Promise.all([bob.page.reload(), addIdea(alice, "While Bob reloads")]);
  await expect(bob.page.getByText("While Bob reloads")).toBeVisible();
  for (const { page } of [alice, bob]) await expect(page.getByText("● Online (2)")).toBeVisible();
  await waitUntilDirect(bob, alice);
  await waitUntilDirect(alice, bob);
  await closeAll(alice, bob);
});

test("with a key, the relay does not even see how they get in touch", async ({ browser }) => {
  const path = `/#key=${randomBytes(32).toString("base64url")}`;
  const [alice, bob] = [await open(browser, path), await open(browser, path)];
  await waitUntilDirect(alice, bob);
  const seen = [...alice.traffic, ...bob.traffic].join("\n");
  expect(seen).toContain('"ENCRYPTED"');
  for (const hidden of ["SIGNAL", "candidate", "fingerprint", "probe"]) expect(seen).not.toContain(hidden);
  await closeAll(alice, bob);
});

test("a browser without WebRTC uses the relay, like those it talks to", async ({ browser }) => {
  const room = `/?room=${randomUUID()}`;
  const alice = await open(browser, room);
  const bob = await open(browser, room, (page) =>
    page.addInitScript(() => Reflect.deleteProperty(window, "RTCPeerConnection"))
  );
  for (const [from, to, idea] of [[alice, bob, "to Bob"], [bob, alice, "to Alice"]] as const) {
    await addIdea(from, idea);
    await expect(to.page.getByText(idea)).toBeVisible();
    expect(from.traffic.some((message) => message.includes(idea))).toBe(true);
  }
  await closeAll(alice, bob);
});
