// The live demo on the built site: the packages load in the browser from
// their sources, and each feature the page lists works as it says.
import { expect, test } from "@playwright/test";

const base = process.env.DOCS_BASE ?? "/mutaflow/";

let errors = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${base}demo`);
  await expect(page.getByTestId("todo")).toHaveCount(3);
});

test.afterEach(() => {
  expect(errors, "errors thrown in the page").toEqual([]);
});

const todo = (page, title) => page.getByTestId("todo").filter({ hasText: title });
const serverLog = (page) => page.getByTestId("server-log");
const outbox = (page) => page.getByTestId("outbox");

test("adding a todo shows it at once and replaces it with the saved one", async ({ page }) => {
  await page.getByLabel("New todo").fill("Call mum");
  await page.getByRole("button", { name: "Add", exact: true }).click();

  await expect(todo(page, "Call mum")).toContainText("saving…");
  await expect(serverLog(page)).toContainText("createTodo: saved");
  await expect(todo(page, "Call mum")).not.toContainText("saving…");
  await expect(outbox(page)).toHaveText("All changes are saved.");
});

test("quick clicks on one todo are sent in order and the last one wins, with no conflict", async ({ page }) => {
  const box = page.getByLabel("Done: Buy oat milk");
  await box.click();
  // In flight with a normal network: saving, not waiting in the outbox.
  await expect(todo(page, "Buy oat milk")).toContainText("saving…");
  await expect(todo(page, "Buy oat milk")).not.toContainText("waiting");
  await box.click();
  await box.click();

  await expect(serverLog(page).getByText("toggleTodo: saved")).toHaveCount(3);
  await expect(serverLog(page)).not.toContainText("refused");
  await expect(page.locator(".mf-conflict")).toHaveCount(0);
  await expect(box).toBeChecked();
  await expect(outbox(page)).toHaveText("All changes are saved.");
});

test("a lost answer is retried and answered from the idempotency store, so it is saved once", async ({ page }) => {
  await page.getByRole("button", { name: "Lost answer" }).click();
  await page.getByLabel("Done: Buy oat milk").check();

  await expect(serverLog(page)).toContainText("answered from the idempotency store");
  await expect(serverLog(page).getByText("toggleTodo: saved")).toHaveCount(1);
  await expect(page.getByLabel("Done: Buy oat milk")).toBeChecked();
});

test("offline changes wait in the outbox and are sent when the network is back", async ({ page }) => {
  await page.getByRole("button", { name: "Offline" }).click();
  await page.getByLabel("Done: Water the plants").check();

  await expect(outbox(page)).toHaveText("1 change waiting in the outbox.");
  await expect(todo(page, "Water the plants")).toContainText("waiting");
  await expect(page.getByLabel("Done: Water the plants")).toBeChecked(); // kept on screen while it waits

  await page.getByRole("button", { name: "Normal" }).click();
  await page.getByRole("button", { name: "Send now" }).click();

  await expect(outbox(page)).toHaveText("All changes are saved.");
  await expect(page.getByLabel("Done: Water the plants")).toBeChecked();
  await expect(serverLog(page)).toContainText("toggleTodo: saved");
});

test("an edit on an old version is a conflict, and the user's change can be applied on top", async ({ page }) => {
  await todo(page, "Buy oat milk").getByRole("button", { name: "Ann edits" }).click();
  await page.getByLabel("Done: Buy oat milk").check();

  const alert = page.getByRole("alert");
  await expect(alert).toContainText("it is now “Buy oat milk (Ann)”");
  await expect(page.getByLabel("Done: Buy oat milk")).not.toBeChecked();

  await alert.getByRole("button", { name: "Apply mine on top" }).click();
  await expect(page.getByLabel("Done: Buy oat milk (Ann)")).toBeChecked();
  await expect(serverLog(page).getByText("toggleTodo: saved")).toHaveCount(1);
  await expect(alert).toHaveCount(0);
});

test("a delete can be undone within its window, and no request is sent", async ({ page }) => {
  await page.getByRole("button", { name: "Delete Book the dentist" }).click();
  await expect(page.getByTestId("todo")).toHaveCount(2);

  await page.getByRole("status").getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("todo")).toHaveCount(3);
  await page.waitForTimeout(500);
  await expect(serverLog(page)).toContainText("No requests yet.");
});

test("the floating devtools count new failures, open with the focus on a tab, and close with Escape", async ({ page }) => {
  const toggle = page.getByRole("button", { name: /^Mutaflow devtools:/ });
  await expect(toggle).toHaveAccessibleName("Mutaflow devtools: 0 running, 0 new failures");

  // A conflict is a failure the server answered.
  await todo(page, "Buy oat milk").getByRole("button", { name: "Ann edits" }).click();
  await page.getByLabel("Done: Buy oat milk").check();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(toggle).toHaveAccessibleName("Mutaflow devtools: 0 running, 1 new failure");

  await toggle.click();
  const dialog = page.getByRole("dialog", { name: "Mutaflow devtools" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("tab", { name: "Timeline" })).toBeFocused();
  await page.keyboard.press("End");
  await expect(dialog.getByRole("tab", { name: "Outbox" })).toBeFocused();
  await expect(dialog.getByTestId("outbox-count")).toHaveText("Nothing waiting");

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAccessibleName("Mutaflow devtools: 0 running, 0 new failures");
});

test("the devtools tabs show the runs", async ({ page }) => {
  await page.getByLabel("Done: Buy oat milk").check();
  await expect(serverLog(page)).toContainText("toggleTodo: saved");

  await expect(page.getByText("Mutation Timeline")).toBeVisible();
  await page.getByRole("tab", { name: "Faults" }).click();
  await expect(page.getByRole("button", { name: "Apply fault" })).toBeVisible();
  await page.getByRole("tab", { name: "Time travel" }).click();
  await expect(page.getByTestId("time-travel-step")).toContainText("of");
});

test("the guide walks through the steps, sets the network a step needs and shows its code", async ({ page }) => {
  const step = page.getByTestId("guide-step");
  await expect(step).toContainText("1. Instant, and in order");
  await page.getByRole("button", { name: "Show the code" }).click();
  await expect(page.locator(".mf-code")).toContainText('concurrency: { mode: "queue"');

  await page.getByRole("tab", { name: "Step 3: Go offline" }).click();
  await expect(step).toContainText("Go offline");
  await page.getByRole("button", { name: "Go offline" }).click();
  await expect(page.getByRole("button", { name: "Offline", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".mf-code")).toContainText("createMutationOutbox");

  await page.getByRole("button", { name: "Next" }).click();
  await expect(step).toContainText("4. Lose an answer");
});

test("reset starts the demo over", async ({ page }) => {
  await page.getByRole("button", { name: "Offline", exact: true }).click();
  await page.getByLabel("Done: Buy oat milk").check();
  await expect(outbox(page)).toHaveText("1 change waiting in the outbox.");

  await page.getByRole("button", { name: "Reset demo" }).first().click();
  await expect(page.getByLabel("Done: Buy oat milk")).not.toBeChecked();
  await expect(outbox(page)).toHaveText("All changes are saved.");
  await expect(serverLog(page)).toHaveText("No requests yet.");
  await expect(page.getByRole("button", { name: "Normal", exact: true })).toHaveAttribute("aria-pressed", "true");
});
