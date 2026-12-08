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

test("a lost answer is retried and answered from the idempotency store, so it is saved once", async ({ page }) => {
  await page.getByRole("button", { name: "Lost answer" }).click();
  await page.getByLabel("Done: Buy oat milk").check();

  await expect(serverLog(page)).toContainText("answered from the idempotency store");
  await expect(serverLog(page).getByText("toggleTodo: saved")).toHaveCount(1);
  await expect(page.getByLabel("Done: Buy oat milk")).toBeChecked();
});

test("offline changes wait in the outbox and are sent when the network is back", async ({ page }) => {
  await page.getByRole("button", { name: "Offline" }).click();
  await page.getByLabel("Done: Water the plants").click(); // not check(): the change rolls back at once

  await expect(outbox(page)).toHaveText("1 change waiting in the outbox.");
  await expect(todo(page, "Water the plants")).toContainText("waiting");
  await expect(page.getByLabel("Done: Water the plants")).not.toBeChecked();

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

test("the devtools tabs show the runs", async ({ page }) => {
  await page.getByLabel("Done: Buy oat milk").check();
  await expect(serverLog(page)).toContainText("toggleTodo: saved");

  await expect(page.getByText("Mutation Timeline")).toBeVisible();
  await page.getByRole("tab", { name: "Faults" }).click();
  await expect(page.getByRole("button", { name: "Apply fault" })).toBeVisible();
  await page.getByRole("tab", { name: "Time travel" }).click();
  await expect(page.getByTestId("time-travel-step")).toContainText("of");
});
