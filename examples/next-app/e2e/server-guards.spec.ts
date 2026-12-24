import { expect, test, type Page } from "@playwright/test";

// What the action client (lib/action-client.ts) adds to every action: the user
// from a cookie, an audit entry written after the response, a readable answer
// for an unexpected error, and a rate limit the client waits out.

function fieldError(page: Page) {
  // In <main>: Next.js keeps an alert of its own outside it, with the page title for screen readers.
  return page.getByRole("main").getByRole("alert").filter({ hasText: /\S/ });
}

function uniqueTitle(label: string) {
  return `${label} ${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

async function createTodo(page: Page, title: string) {
  await page.getByPlaceholder("Create a todo through a real server action").fill(title);
  await page.getByRole("button", { name: "Create todo" }).click();
}

function savedRow(page: Page, title: string) {
  return page.getByRole("listitem").filter({ hasText: title }).filter({ hasNotText: "(pending)" });
}

test("each call is audited with the user from the cookie, after the response", async ({ page, context }) => {
  const title = uniqueTitle("Audited");
  await page.goto("/");
  const user = (await context.cookies()).find((cookie) => cookie.name === "demo-user")?.value;
  expect(user).toMatch(/^user-/);

  await createTodo(page, title);
  await expect(savedRow(page, title)).toHaveCount(1);

  await expect
    .poll(async () => {
      const entries = (await (await page.request.get("/api/audit")).json()) as Array<Record<string, unknown>>;
      return entries.find((entry) => entry.action === "createTodoAction" && entry.actor === user);
    })
    .toMatchObject({ outcome: "success", actor: user });
});

test("an unexpected server error comes back as handleError's message, and the todo is rolled back", async ({ page }) => {
  await page.goto("/");
  await createTodo(page, "simulate outage");

  await expect(fieldError(page)).toHaveText("Something went wrong on our side. Try again.");
  await expect(page.getByRole("listitem").filter({ hasText: "simulate outage" })).toHaveCount(0);
});

test("over the rate limit, the sixth todo waits on screen and is saved when the window allows it", async ({ page }) => {
  test.setTimeout(60_000);
  const titles = Array.from({ length: 6 }, (_, index) => uniqueTitle(`Limited ${index + 1}`));
  await page.goto("/");

  for (const title of titles.slice(0, 5)) {
    await createTodo(page, title);
    await expect(savedRow(page, title)).toHaveCount(1);
  }

  const startedAt = Date.now();
  await createTodo(page, titles[5]);
  // Still pending while it waits, with no error.
  await expect(page.getByRole("listitem").first()).toContainText(`${titles[5]} (pending)`);
  await page.waitForTimeout(1_000);
  await expect(page.getByRole("listitem").first()).toContainText("(pending)");
  await expect(fieldError(page)).toHaveCount(0);

  await expect(savedRow(page, titles[5])).toHaveCount(1, { timeout: 15_000 });
  expect(Date.now() - startedAt).toBeGreaterThan(1_000);
  await expect(fieldError(page)).toHaveCount(0);
});

test("a toggle on a todo deleted elsewhere shows the server's message", async ({ page, context }) => {
  const title = uniqueTitle("Gone");
  // This page gets no realtime updates (its stream is down), so it still
  // shows the todo after the other tab deletes it.
  await page.route("**/api/invalidations", (route) => route.abort());
  await page.goto("/");
  await createTodo(page, title);
  await expect(savedRow(page, title)).toHaveCount(1);

  // Another tab deletes it, and the undo window passes.
  const other = await context.newPage();
  await other.goto("/");
  await other.getByRole("button", { name: `Delete: ${title}` }).click();
  await expect(other.getByRole("listitem").filter({ hasText: title })).toHaveCount(0);
  await expect(other.getByRole("button", { name: "Undo" })).toHaveCount(0, { timeout: 6_000 });

  await page.getByRole("checkbox", { name: `Done: ${title}` }).click();
  await expect(fieldError(page)).toHaveText("This todo no longer exists");
});
