import { defineConfig, devices } from "@playwright/test";

const port = 4180;

// mutaflow in real browsers: IndexedDB, BroadcastChannel, Web Locks, going
// offline and closing tabs behave a little differently in each engine.
// Run `npm run build` first; `npm run test:browser` does.
export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.mjs",
  workers: 1,
  timeout: 30_000,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: { baseURL: `http://localhost:${port}`, trace: "retain-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: {
    command: `node tests/browser/server.mjs ${port}`,
    cwd: "../..",
    url: `http://localhost:${port}/api/state`,
    reuseExistingServer: !process.env.CI,
  },
});
