// Every page of the built site: no accessibility problem axe calls serious or
// critical, and on a phone nothing is wider than the screen.
import { readdirSync } from "node:fs";
import path from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const base = process.env.DOCS_BASE ?? "/mutaflow/";
const dist = path.join(import.meta.dirname, "../.vitepress/dist");

function routes(dir, prefix = "") {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return entry.name === "assets" ? [] : routes(path.join(dir, entry.name), `${prefix}${entry.name}/`);
    if (!entry.name.endsWith(".html") || entry.name === "404.html") return [];
    return [`${prefix}${entry.name.replace(/\.html$/, "").replace(/^index$/, "")}`];
  });
}

const pages = routes(dist).sort();

const summary = (violations) =>
  violations.map(
    (violation) =>
      `${violation.impact} ${violation.id}: ${violation.help}\n${violation.nodes
        .slice(0, 3)
        .map((node) => `    ${node.target.join(" ")}`)
        .join("\n")}`,
  );

for (const route of pages) {
  test(`/${route}: no serious accessibility problem`, async ({ page }) => {
    await page.goto(`${base}${route}`);
    if (route === "demo") await expect(page.getByTestId("todo")).toHaveCount(3);
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(summary(violations.filter((violation) => ["serious", "critical"].includes(violation.impact)))).toEqual([]);
  });
}

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 740 }, isMobile: true, hasTouch: true });

  for (const route of pages) {
    test(`/${route}: nothing is wider than the screen`, async ({ page }) => {
      await page.goto(`${base}${route}`);
      if (route === "demo") await expect(page.getByTestId("todo")).toHaveCount(3);
      // Code blocks and tables scroll inside themselves; the page must not.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
    });
  }

  test("the demo works with taps", async ({ page }) => {
    await page.goto(`${base}demo`);
    await expect(page.getByTestId("todo")).toHaveCount(3);
    await page.getByLabel("New todo").fill("From the phone");
    await page.getByRole("button", { name: "Add", exact: true }).tap();
    await expect(page.getByTestId("todo").filter({ hasText: "From the phone" })).toBeVisible();
    await expect(page.getByTestId("server-log")).toContainText("createTodo: saved");
  });
});
