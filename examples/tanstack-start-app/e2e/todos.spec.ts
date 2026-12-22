import { expect, test, type Page } from "@playwright/test";

const uniqueTitle = (label: string) => `${label} ${Math.random().toString(36).slice(2, 9)}`;
const row = (page: Page, title: string) => page.getByRole("listitem").filter({ hasText: title });
const checkbox = (page: Page, title: string) => page.getByRole("checkbox", { name: `Done: ${title}` });

async function add(page: Page, title: string) {
  await page.getByLabel("New todo").fill(title);
  await page.getByRole("button", { name: "Add", exact: true }).click();
}

/** A todo that is saved and loaded, not only optimistic. */
async function addSaved(page: Page, title: string) {
  await add(page, title);
  await expect(checkbox(page, title)).toBeEnabled();
}

async function rename(page: Page, from: string, to: string) {
  await page.getByRole("button", { name: `Rename: ${from}` }).click();
  await page.getByLabel("New title").fill(to);
  await page.getByRole("button", { name: "Save", exact: true }).click();
}

/** Records what the row of `title` looks like in every frame, each look once. */
async function recordRow(page: Page, title: string) {
  await page.evaluate((text) => {
    const looks: string[] = [];
    (window as any).looks = looks;
    const record = () => {
      const items = [...document.querySelectorAll("li")].filter((li) => li.textContent?.includes(text));
      const [item] = items;
      const look = !item
        ? "missing"
        : items.length > 1
          ? "twice"
          : `${item.dataset.pending ? "pending " : ""}${item.querySelector("input")!.checked ? "done" : "open"}`;
      if (looks.at(-1) !== look) looks.push(look);
      requestAnimationFrame(record);
    };
    record();
  }, title);
  return () => page.evaluate(() => (window as any).looks as string[]);
}

/** Waits for the reload of the loader data that follows a mutation. */
const nextReload = (page: Page) => page.waitForResponse((response) => new URL(response.url()).pathname.startsWith("/_serverFn/"));

test("a new todo shows at once and never leaves the screen until the loaded one replaces it", async ({ page }) => {
  const title = uniqueTitle("Add");
  await page.goto("/");
  const looks = await recordRow(page, title);

  await add(page, title);
  await expect(checkbox(page, title)).toBeEnabled();

  // Polled: the last look is recorded a frame after the assertion above can see it.
  await expect.poll(looks).toEqual(["missing", "pending open", "open"]);
  await page.reload();
  await expect(row(page, title)).toHaveCount(1);
});

test("a checkbox does not flicker back while the todos load again", async ({ page }) => {
  const title = uniqueTitle("Toggle");
  await page.goto("/");
  await addSaved(page, title);
  const looks = await recordRow(page, title);

  const reloaded = nextReload(page);
  await checkbox(page, title).click();
  await reloaded;
  // Long enough for a late render to show.
  await page.waitForTimeout(300);

  expect(await looks()).toEqual(["open", "done"]);
});

test("four quick clicks on a checkbox send two calls and end as the last click", async ({ page }) => {
  const title = uniqueTitle("Quick");
  await page.goto("/");
  await addSaved(page, title);
  let calls = 0;
  page.on("request", (request) => (calls += request.url().endsWith("/api/todos/toggle") ? 1 : 0));

  await checkbox(page, title).evaluate(async (input: HTMLInputElement) => {
    for (let click = 0; click < 4; click += 1) {
      input.click();
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  });
  await expect.poll(() => calls).toBe(2);
  await page.waitForLoadState("networkidle");

  await page.reload();
  await expect(checkbox(page, title)).not.toBeChecked();
  expect(calls).toBe(2);
});

test("an empty title never reaches the server, and a taken one comes back on the field", async ({ page }) => {
  const title = uniqueTitle("Taken");
  await page.goto("/");
  let calls = 0;
  page.on("request", (request) => (calls += request.url().endsWith("/api/todos/create") ? 1 : 0));

  await add(page, "   ");
  await expect(page.getByRole("alert")).toHaveText("Title is required");
  expect(calls).toBe(0);

  await addSaved(page, title);
  await add(page, title);
  await expect(page.getByRole("alert")).toHaveText("This title is taken");
  await expect(row(page, title)).toHaveCount(1);
  await expect(page.getByLabel("New todo")).toHaveValue(title);
});

test("a rename of a todo that someone else renamed is a conflict, and can be kept", async ({ page, context }) => {
  const title = uniqueTitle("Conflict");
  await page.goto("/");
  await addSaved(page, title);
  const other = await context.newPage();
  await other.goto("/");
  await rename(other, title, `${title} theirs`);
  await expect(row(other, `${title} theirs`)).toBeVisible();
  await other.waitForLoadState("networkidle");

  await rename(page, title, `${title} mine`);
  await expect(page.getByRole("alert")).toContainText(`Someone renamed it to “${title} theirs”`);

  await page.getByRole("button", { name: `Keep “${title} mine”` }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  await page.reload();
  await expect(row(page, `${title} mine`)).toHaveCount(1);
});

test("a rename made offline stays on screen, and is sent when the connection is back", async ({ page, context }) => {
  const title = uniqueTitle("Offline");
  await page.goto("/");
  await addSaved(page, title);

  await context.setOffline(true);
  await rename(page, title, `${title} renamed`);
  await expect(page.getByRole("status")).toHaveText("1 not saved yet");
  await expect(row(page, `${title} renamed`)).toBeVisible();
  const looks = await recordRow(page, `${title} renamed`);

  const reloaded = nextReload(page);
  await context.setOffline(false);
  await expect(page.getByRole("status")).toHaveCount(0);
  await reloaded;
  await page.waitForTimeout(300);
  expect(await looks()).toEqual(["open"]);

  await page.reload();
  await expect(row(page, `${title} renamed`)).toHaveCount(1);
});

test("a retry after a lost answer does not add the todo twice", async ({ page }) => {
  const title = uniqueTitle("Lost");
  await page.goto("/");
  const ids: (string | undefined)[] = [];
  await page.route("**/api/todos/create", async (route) => {
    ids.push(route.request().headers()["x-mutaflow-mutation-id"]);
    if (ids.length > 1) return route.continue();
    await route.fetch(); // the server saves it
    return route.abort();
  });

  await addSaved(page, title);

  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
  await page.reload();
  await expect(row(page, title)).toHaveCount(1);
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("the form adds a todo, and shows the server's error", async ({ page }) => {
    const title = uniqueTitle("No JS");
    await page.goto("/");
    await add(page, title);
    await expect(row(page, title)).toHaveCount(1);
    await expect(page).toHaveURL("/");

    await add(page, "");
    await expect(page.getByRole("alert")).toHaveText("Title is required");
  });
});
