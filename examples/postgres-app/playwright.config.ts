import { defineConfig, devices } from "@playwright/test";

import { SERVERS } from "./e2e/servers";

// Runs against the production build: run `npm run build` first. Two servers
// start together on one database (DATABASE_URL).
export default defineConfig({
  testDir: "e2e",
  // The tests that drop connections would disturb the others.
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["github"], ["html", { open: "never" }]] : "list",
  use: { trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: Object.values(SERVERS).map((url) => ({
    command: `npm run start -- -p ${new URL(url).port}`,
    url: `${url}/shop/ready`,
    reuseExistingServer: false,
    timeout: 60_000,
  })),
});
