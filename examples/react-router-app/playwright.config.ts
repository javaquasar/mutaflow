import { defineConfig, devices } from "@playwright/test";

const port = 3220;

// Runs against the production build: run `npm run build` first.
export default defineConfig({
  testDir: "e2e",
  // Every test adds its own todos, so they can share the server.
  fullyParallel: true,
  workers: 4,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${port}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm run start",
    env: { PORT: String(port), NODE_ENV: "production" },
    url: `http://localhost:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
