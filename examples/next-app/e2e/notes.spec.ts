import { expect, test, type Page } from "@playwright/test";

// Every test edits its own note: any note id opens a fresh one.
function uniqueNoteId(label: string) {
  return `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

async function rename(page: Page, title: string) {
  await page.getByLabel("Title").fill(title);
  await page.getByRole("button", { name: "Save" }).click();
}

/** Fails every server action call as a network error, as when the connection drops. */
async function dropServerActions(page: Page) {
  await page.route("**/*", (route) => {
    const request = route.request();
    return request.method() === "POST" && request.headers()["next-action"]
      ? route.abort("internetdisconnected")
      : route.continue();
  });
}

test("an edit made on an old version asks what to keep, and Keep mine saves over the change", async ({ context }) => {
  const url = `/notes/${uniqueNoteId("conflict")}`;
  const first = await context.newPage();
  const second = await context.newPage();
  await first.goto(url);
  await second.goto(url);

  await rename(first, "From the first tab");
  await expect(first.getByTestId("note-title")).toHaveText("From the first tab");

  // The second tab still shows version 1.
  await rename(second, "From the second tab");
  const alert = second.getByRole("main").getByRole("alert");
  await expect(alert).toContainText("Changed meanwhile: “From the first tab” (version 2)");

  await alert.getByRole("button", { name: "Keep mine" }).click();
  await expect(second.getByTestId("note-title")).toHaveText("From the second tab");
  await expect(second.getByTestId("note-version")).toHaveText("3");
  await expect(second.getByTestId("note-writes")).toHaveText("2");
});

test("a save in one tab shows as saving in the other", async ({ context }) => {
  const url = `/notes/${uniqueNoteId("tabs")}`;
  const first = await context.newPage();
  const second = await context.newPage();
  await first.goto(url);
  await second.goto(url);

  await rename(first, "Shared");

  await expect(second.getByTestId("note-status")).toHaveText("Saving in another tab…");
  await expect(first.getByTestId("note-status")).toHaveText("Saved");
  await expect(second.getByTestId("note-status")).toHaveText("");
});

test("an edit made offline is kept across a reload and saved once when the connection is back", async ({ page }) => {
  const url = `/notes/${uniqueNoteId("offline")}`;
  await page.goto(url);
  await dropServerActions(page);

  await rename(page, "Written offline");
  await expect(page.getByTestId("note-outbox")).toContainText("1 change not saved yet");

  // Still kept after a reload (IndexedDB), and still not sent.
  await page.reload();
  await expect(page.getByTestId("note-outbox")).toContainText("1 change not saved yet");
  await expect(page.getByTestId("note-title")).toHaveText("Untitled");

  await page.unroute("**/*");
  await page.getByRole("button", { name: "Retry now" }).click();
  await expect(page.getByTestId("note-outbox")).toHaveCount(0);

  await page.reload();
  await expect(page.getByTestId("note-title")).toHaveText("Written offline");
  await expect(page.getByTestId("note-writes")).toHaveText("1");
});
