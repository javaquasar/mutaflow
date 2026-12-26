import { expect, test, type Locator, type Page } from "@playwright/test";

const side = (page: Page, name: "mutaflow" | "useMutation") => page.getByRole("region", { name, exact: true });
const item = (list: Locator, name: string) => list.getByRole("checkbox", { name, exact: true });
const saved = (list: Locator) => expect(list.getByRole("status")).toHaveCount(0);

async function add(list: Locator, name: string) {
  await list.getByLabel("New item").fill(name);
  await list.getByRole("button", { name: "Add" }).click();
}

/** Records every look of the list `name`, frame by frame: "Milk+ Eggs Tea?" is ticked, open, pending. */
async function record(page: Page, name: "mutaflow" | "useMutation") {
  await page.evaluate((title) => {
    const looks: string[] = [];
    ((window as any).looks ??= {})[title] = looks;
    const frame = () => {
      const look = [...document.querySelectorAll(`section[aria-label="${title}"] li`)]
        .map((li) => `${li.textContent}${li.querySelector("input")!.checked ? "+" : ""}${(li as HTMLElement).dataset.pending ? "?" : ""}`)
        .join(" ");
      if (looks.at(-1) !== look) looks.push(look);
      requestAnimationFrame(frame);
    };
    frame();
  }, name);
  return () => page.evaluate((title) => (window as any).looks[title] as string[], name);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(item(side(page, "mutaflow"), "Eggs")).toBeVisible();
  await expect(item(side(page, "useMutation"), "Eggs")).toBeVisible();
});

test("a refused change takes back only itself; a snapshot takes back the other change too", async ({ page }) => {
  const mutaflow = await record(page, "mutaflow");
  const plain = await record(page, "useMutation");

  await page.getByRole("button", { name: "Tick two, the first is refused" }).click();
  for (const name of ["mutaflow", "useMutation"] as const) {
    await expect(side(page, name).getByRole("alert")).toHaveText("The shop refused this change.");
    await saved(side(page, name));
    await expect(item(side(page, name), "Eggs")).toBeChecked();
    await expect(item(side(page, name), "Milk")).not.toBeChecked();
  }

  await expect.poll(mutaflow).toEqual(["Milk Eggs", "Milk+ Eggs", "Milk+ Eggs+", "Milk Eggs+"]);
  // The tick of Eggs goes away while it is being saved, and comes back.
  await expect.poll(plain).toEqual(["Milk Eggs", "Milk+ Eggs", "Milk+ Eggs+", "Milk Eggs", "Milk Eggs+"]);
});

test("after a lost answer the retry adds the item once; without a mutation id, twice", async ({ page }) => {
  await page.getByRole("button", { name: "Add bread, lose the answer" }).click();
  for (const name of ["mutaflow", "useMutation"] as const) {
    await expect(item(side(page, name), "Bread").first()).toBeEnabled();
    await saved(side(page, name));
  }

  await page.reload();
  await expect(item(side(page, "mutaflow"), "Bread")).toHaveCount(1);
  await expect(item(side(page, "useMutation"), "Bread")).toHaveCount(2);
});

test("changes made offline survive a reload, and never show as the whole list", async ({ page }) => {
  await page.getByLabel(/^Offline/).check();
  for (const name of ["mutaflow", "useMutation"] as const) {
    await item(side(page, name), "Milk").click();
    await add(side(page, name), "Tea");
    await expect(side(page, name).getByRole("status")).toHaveText("2 not saved yet");
    await expect(item(side(page, name), "Milk")).toBeChecked();
  }

  await page.reload();
  const list = side(page, "mutaflow");
  await expect(list.getByRole("status")).toHaveText("2 not saved yet");
  await expect(list.getByText("The list loads when you are back online.")).toBeVisible();
  await expect(list.getByRole("listitem")).toHaveCount(0);
  await expect(side(page, "useMutation").getByRole("status")).toHaveCount(0);
  const looks = await record(page, "mutaflow");

  await page.getByLabel(/^Offline/).uncheck();
  await saved(list);
  await expect(item(list, "Tea")).toBeEnabled();
  // From the first frame with the list, the changes are on it.
  await expect.poll(looks).toEqual(["", "Milk+ Eggs Tea?", "Milk+ Eggs Tea"]);

  await page.reload();
  await expect(item(list, "Tea")).toBeVisible();
  await expect(item(list, "Milk")).toBeChecked();
  // TanStack Query kept them in memory only.
  await expect(item(side(page, "useMutation"), "Eggs")).toBeVisible();
  await expect(item(side(page, "useMutation"), "Tea")).toHaveCount(0);
});

test("four quick clicks on a checkbox send two calls and end as the last click", async ({ page }) => {
  const list = side(page, "mutaflow");
  let calls = 0;
  page.on("request", (request) => (calls += request.url().endsWith("/mutaflow/set-bought") ? 1 : 0));

  await item(list, "Milk").evaluate(async (input: HTMLInputElement) => {
    for (let click = 0; click < 4; click += 1) {
      input.click();
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  });
  await expect(list.getByRole("status")).toHaveCount(1);
  await saved(list);

  await page.reload();
  await expect(item(list, "Milk")).not.toBeChecked();
  expect(calls).toBe(2);
});

test("a refetch while a change is on its way does not flicker it", async ({ page }) => {
  const list = side(page, "mutaflow");
  await item(list, "Milk").click();
  const looks = await record(page, "mutaflow");
  await page.waitForTimeout(300);

  // TanStack Query refetches when the window gets the focus back.
  const refetched = page.waitForResponse((response) => response.url().endsWith("/mutaflow/items"));
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await refetched;
  await expect(list.getByRole("status")).toHaveCount(1);
  await saved(list);
  await page.waitForTimeout(400);

  expect(await looks()).toEqual(["Milk+ Eggs"]);
});
