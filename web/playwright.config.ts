import { defineConfig } from "@playwright/test";

/**
 * Real browsers against the real backend. Start the backend first (see README);
 * its ALLOWED_ORIGINS must include this origin.
 */
const port = process.env.WEB_PORT ?? "5173";

export default defineConfig({
  testDir: "e2e",
  timeout: 45_000,
  expect: { timeout: 8_000 },
  // Each worker queues in its own time control, so tests never get matched
  // with each other. There are three, hence three workers.
  workers: 3,
  fullyParallel: true,
  reporter: "list",
  use: {
    baseURL: `http://localhost:${port}`,
    channel: process.env.E2E_CHANNEL ?? "chrome",
    screenshot: "only-on-failure",
    actionTimeout: 10_000,
  },
  webServer: {
    command: "npm run dev",
    url: `http://localhost:${port}`,
    reuseExistingServer: true,
  },
});
