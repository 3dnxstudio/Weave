import { startClient } from "./client.js";
import type { FrameInit } from "./protocol.js";

// Entry point of `public/frame.html`, bundled as `frame.js` by `vite.config.ts`.

const root = document.getElementById("root")!;

// This page runs any code it receives, so it must refuse to start outside a sandbox. Otherwise another
// site could open it directly and run code on the Playground's own origin.
if (window.origin !== "null") {
  root.textContent = "This page only runs inside the Weave Playground.";
} else {
  const onInit = (event: MessageEvent<FrameInit>): void => {
    const port = event.ports[0];
    if (event.source !== window.parent || !port) return;
    window.removeEventListener("message", onInit);
    startClient(port, event.data, root);
  };
  window.addEventListener("message", onInit);
}
