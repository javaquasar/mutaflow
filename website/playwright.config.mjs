import { defineConfig, devices } from "@playwright/test";

const port = 4174;

// Drives the live demo of the built site: run `npm run build` first.
export default defineConfig({
  testDir: "e2e",
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: { baseURL: `http://localhost:${port}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npx vitepress preview --port ${port}`,
    url: `http://localhost:${port}/mutaflow/`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
