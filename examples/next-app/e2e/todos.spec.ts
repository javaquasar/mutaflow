import { expect, test, type Page } from "@playwright/test";

// Next.js renders its own route announcer with role="alert"; the form error is
// the one with text.
function fieldError(page: Page) {
  return page.getByRole("alert").filter({ hasText: /\S/ });
}

// The example keeps todos in memory for the life of the server, so every test
// uses its own titles.
function uniqueTitle(label: string) {
  return `${label} ${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

test("an empty title is rejected in the form and never reaches the server", async ({ page }) => {
  await page.goto("/");
  const items = page.getByRole("listitem");
  const before = await items.count();

  await page.getByPlaceholder("Create a todo through a real server action").fill("   ");
  await page.getByRole("button", { name: "Create todo" }).click();

  await expect(fieldError(page)).toHaveText("Title is required");
  await expect(items).toHaveCount(before);
});

test("a new todo shows optimistically, then persists with the real id", async ({ page }) => {
  const title = uniqueTitle("Ship e2e");
  await page.goto("/");

  const input = page.getByPlaceholder("Create a todo through a real server action");
  await input.fill(`  ${title}  `);
  await page.getByRole("button", { name: "Create todo" }).click();

  // Optimistic: shown at once, marked pending.
  await expect(page.getByRole("listitem").first()).toContainText(`${title} (pending)`);
  // Then the revalidated server data replaces it, trimmed by the schema.
  await expect(page.getByRole("listitem").first()).toHaveText(title);
  await expect(input).toHaveValue("");

  await page.reload();
  await expect(page.getByRole("listitem").first()).toHaveText(title);
});

test("a duplicate title comes back from the server as a field error and keeps the input", async ({ page }) => {
  const title = uniqueTitle("Duplicate");
  await page.goto("/");

  const input = page.getByPlaceholder("Create a todo through a real server action");
  const submit = page.getByRole("button", { name: "Create todo" });
  await input.fill(title);
  await submit.click();
  await expect(page.getByRole("listitem").first()).toHaveText(title);

  await input.fill(title);
  await submit.click();

  await expect(fieldError(page)).toHaveText(`"${title}" already exists`);
  await expect(input).toHaveValue(title);
  // The optimistic item was rolled back: the title is listed once.
  await expect(page.getByRole("listitem").filter({ hasText: title })).toHaveCount(1);
});
