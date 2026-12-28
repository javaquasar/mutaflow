import { expect, test, type Page } from "@playwright/test";

// Next.js renders its own route announcer with role="alert"; the form error is
// the one with text.
function fieldError(page: Page) {
  // In <main>: Next.js keeps an alert of its own outside it, with the page title for screen readers.
  return page.getByRole("main").getByRole("alert").filter({ hasText: /\S/ });
}

// A saved todo: its title, no "(pending)" marker, and its Delete button.
async function expectSaved(page: Page, title: string, row = page.getByRole("listitem").first()) {
  await expect(row).toContainText(title);
  await expect(row).not.toContainText("(pending)");
  await expect(row.getByRole("button", { name: `Delete: ${title}` })).toBeVisible();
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
  await expectSaved(page, title);
  await expect(input).toHaveValue("");

  await page.reload();
  await expectSaved(page, title);
});

test("a retry after a lost response does not create the todo twice", async ({ page }) => {
  const title = uniqueTitle("Lost response");
  await page.goto("/");

  // The first create call reaches the server, which inserts the todo, but its
  // response never reaches the browser. The form retries once with the same
  // mutation id.
  let calls = 0;
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (request.method() !== "POST" || !request.headers()["next-action"]) {
      return route.continue();
    }
    calls += 1;
    if (calls === 1) {
      await route.fetch();
      return route.abort("failed");
    }
    return route.continue();
  });

  await page.getByPlaceholder("Create a todo through a real server action").fill(title);
  await page.getByRole("button", { name: "Create todo" }).click();

  await expectSaved(page, title, page.getByRole("listitem").filter({ hasText: title }));
  // Without idempotency the retry would insert again, or fail with "already exists".
  await expect(fieldError(page)).toHaveCount(0);
  expect(calls).toBe(2);

  await page.unroute("**/*");
  await page.reload();
  await expect(page.getByRole("listitem").filter({ hasText: title })).toHaveCount(1);
});

test("a duplicate title comes back from the server as a field error and keeps the input", async ({ page }) => {
  const title = uniqueTitle("Duplicate");
  await page.goto("/");

  const input = page.getByPlaceholder("Create a todo through a real server action");
  const submit = page.getByRole("button", { name: "Create todo" });
  await input.fill(title);
  await submit.click();
  await expectSaved(page, title);

  await input.fill(title);
  await submit.click();

  await expect(fieldError(page)).toHaveText(`"${title}" already exists`);
  await expect(input).toHaveValue(title);
  // The optimistic item was rolled back: the title is listed once.
  await expect(page.getByRole("listitem").filter({ hasText: title })).toHaveCount(1);
});

test("quick clicks on a checkbox send only the first and the last click to the server", async ({ page }) => {
  const title = uniqueTitle("Toggle");
  await page.goto("/");
  await page.getByPlaceholder("Create a todo through a real server action").fill(title);
  await page.getByRole("button", { name: "Create todo" }).click();
  const checkbox = page.getByRole("checkbox", { name: `Done: ${title}` });
  await expect(checkbox).toBeEnabled();
  await expect(checkbox).not.toBeChecked();

  // Count the server action calls (POST requests with a Next-Action header).
  let calls = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.headers()["next-action"]) {
      calls += 1;
    }
  });

  // Four clicks while the first call (400 ms on the server) is in flight:
  // check, uncheck, check, uncheck. Next.js would send all four, one after
  // another; the flow's "latest" mode skips the two in the middle.
  for (let click = 0; click < 4; click += 1) {
    await checkbox.click();
  }
  await expect(checkbox).not.toBeChecked();
  // useMutationState in another component sees the toggle in flight.
  const row = page.getByRole("listitem").filter({ has: checkbox });
  await expect(row.getByRole("status")).toHaveText("Saving…");
  await expect(page.getByText("Saving toggles: 1 todo")).toBeVisible();

  await expect.poll(() => calls, { timeout: 10_000 }).toBe(2);
  await expect(row.getByRole("status")).toHaveCount(0);
  await expect(page.getByText("Saving toggles: none")).toBeVisible();
  // Nothing else is sent later.
  await page.waitForTimeout(1_500);
  expect(calls).toBe(2);

  await page.reload();
  await expect(page.getByRole("checkbox", { name: `Done: ${title}` })).not.toBeChecked();
});

test("a deleted todo can be undone within the window, and nothing reaches the server", async ({ page }) => {
  const title = uniqueTitle("Undo");
  await page.goto("/");
  await page.getByPlaceholder("Create a todo through a real server action").fill(title);
  await page.getByRole("button", { name: "Create todo" }).click();
  const row = page.getByRole("listitem").filter({ hasText: title });
  await expectSaved(page, title, row);

  let calls = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.headers()["next-action"]) {
      calls += 1;
    }
  });

  await row.getByRole("button", { name: `Delete: ${title}` }).click();
  await expect(row).toHaveCount(0);
  const toast = page.getByRole("status").filter({ hasText: `Deleted “${title}”.` });
  await toast.getByRole("button", { name: "Undo" }).click();

  await expect(toast).toHaveCount(0);
  await expectSaved(page, title, row);
  // Past the 3 s window: the delete was never sent.
  await page.waitForTimeout(3_500);
  expect(calls).toBe(0);
  await page.reload();
  await expect(page.getByRole("listitem").filter({ hasText: title })).toHaveCount(1);
});

test("a delete that is not undone reaches the server when the window ends", async ({ page }) => {
  const title = uniqueTitle("Delete");
  await page.goto("/");
  await page.getByPlaceholder("Create a todo through a real server action").fill(title);
  await page.getByRole("button", { name: "Create todo" }).click();
  const row = page.getByRole("listitem").filter({ hasText: title });
  await expectSaved(page, title, row);

  await row.getByRole("button", { name: `Delete: ${title}` }).click();
  const toast = page.getByRole("status").filter({ hasText: `Deleted “${title}”.` });
  await expect(toast).toBeVisible();
  // The toast goes away when the window ends, and the server deletes the todo.
  await expect(toast).toHaveCount(0, { timeout: 6_000 });
  await expect(row).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole("listitem").filter({ hasText: title })).toHaveCount(0);
});

test("a delete is saved when the user leaves right after it, and the next page does not wait for the undo window", async ({ page }) => {
  const title = uniqueTitle("Leave");
  await page.goto("/");
  await page.getByPlaceholder("Create a todo through a real server action").fill(title);
  await page.getByRole("button", { name: "Create todo" }).click();
  const row = page.getByRole("listitem").filter({ hasText: title });
  await expectSaved(page, title, row);

  let calls = 0;
  page.on("request", (request) => (calls += request.method() === "POST" && request.headers()["next-action"] ? 1 : 0));
  await row.getByRole("button", { name: `Delete: ${title}` }).click();
  await expect(page.getByRole("status").filter({ hasText: `Deleted “${title}”.` })).toBeVisible();
  await page.getByRole("link", { name: "Note editor" }).click();
  await expect(page.getByLabel("Title")).toBeVisible({ timeout: 2_000 });
  expect(calls).toBe(0);
  await expect.poll(() => calls, { timeout: 8_000 }).toBe(1);

  await page.goto("/");
  await expect(page.getByRole("listitem").filter({ hasText: title })).toHaveCount(0);
});

test.describe("before JavaScript has loaded", () => {
  test.use({ javaScriptEnabled: false });

  test("the form posts to the server: an empty title comes back as a field error, then a todo is created", async ({ page }) => {
    const title = uniqueTitle("No JS");
    await page.goto("/");

    const input = page.getByPlaceholder("Create a todo through a real server action");
    await input.fill("   ");
    await page.getByRole("button", { name: "Create todo" }).click();
    await expect(fieldError(page)).toHaveText("Title is required");

    await input.fill(title);
    await page.getByRole("button", { name: "Create todo" }).click();
    await expect(page.getByRole("listitem").filter({ hasText: title })).toHaveCount(1);
    await expect(fieldError(page)).toHaveCount(0);

    // A duplicate is refused by the same server check as with JavaScript, and the text is kept.
    await input.fill(title);
    await page.getByRole("button", { name: "Create todo" }).click();
    await expect(fieldError(page)).toHaveText(`"${title}" already exists`);
    await expect(input).toHaveValue(title);
  });
});
