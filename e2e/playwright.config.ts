import { defineConfig } from "@playwright/test";

/**
 * Uses a browser already installed: Edge on Windows, Chrome elsewhere (GitHub runners have it).
 * Set PW_CHANNEL to pick another one, such as `chrome` or `chrome-beta`.
 */
const channel = process.env.PW_CHANNEL ?? (process.platform === "win32" ? "msedge" : "chrome");
const isCI = Boolean(process.env.CI);

/** First of the two ports used, in case they are taken. */
const port = Number(process.env.E2E_PORT ?? 4174);
export const PLAYGROUND_URL = `http://localhost:${port}`;
export const DEV_URL = `http://localhost:${port + 1}`;

export default defineConfig({
  testDir: ".",
  outputDir: "../test-results",
  fullyParallel: true,
  forbidOnly: isCI,
  // A test that only passes the second time is reported as flaky, with its trace
  retries: isCI ? 1 : 0,
  reporter: isCI ? [["github"], ["list"]] : "list",
  use: {
    baseURL: PLAYGROUND_URL,
    channel,
    viewport: { width: 1440, height: 900 },
    trace: "on-first-retry",
    screenshot: "only-on-failure"
  },
  // Both servers run what the sources contain now, not an earlier build
  webServer: [
    {
      command: `npm run build:playground && npx vite preview --config packages/playground/vite.config.ts --port ${port} --strictPort`,
      url: PLAYGROUND_URL,
      cwd: ".."
    },
    {
      command: `npm run build && npm run weave -- dev examples/kanban.wv --port ${port + 1}`,
      url: DEV_URL,
      cwd: ".."
    }
  ]
});
