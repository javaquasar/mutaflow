import { expect, test, type Page } from "@playwright/test";

// mutaflow/saga: a checkout of three steps (reserve, charge, confirm) behind a
// server action (app/checkout-actions.ts, lib/checkout.ts). When a step fails,
// the steps done before it are undone. Each test gets its own shop.

function uniqueCheckoutId(label: string) {
  return `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

async function placeOrder(page: Page, scenario: "Nothing" | "The card is declined" | "The order service is down") {
  await page.getByLabel("What goes wrong").selectOption({ label: scenario });
  await page.getByRole("button", { name: /Buy a mug/ }).click();
}

// Next.js keeps an empty alert for route announcements: the form's has text.
function failure(page: Page) {
  // In <main>: Next.js keeps an alert of its own outside it, with the page title for screen readers.
  return page.getByRole("main").getByRole("alert").filter({ hasText: /\S/ });
}

async function expectShop(page: Page, shop: { stock: number; charges: number; refunds: number; orders: number }) {
  await expect(page.getByTestId("stock")).toHaveText(String(shop.stock));
  await expect(page.getByTestId("charges")).toHaveText(String(shop.charges));
  await expect(page.getByTestId("refunds")).toHaveText(String(shop.refunds));
  await expect(page.getByTestId("orders")).toHaveText(String(shop.orders));
}

async function expectSteps(page: Page, steps: { reserve: string; charge: string; confirm: string }) {
  await expect(page.getByTestId("step-reserve")).toHaveText(`reserve: ${steps.reserve}`);
  await expect(page.getByTestId("step-charge")).toHaveText(`charge: ${steps.charge}`);
  await expect(page.getByTestId("step-confirm")).toHaveText(`confirm: ${steps.confirm}`);
}

test("an order runs every step: one mug less, one charge, one order", async ({ page }) => {
  await page.goto(`/checkout/${uniqueCheckoutId("ok")}`);
  await expectShop(page, { stock: 2, charges: 0, refunds: 0, orders: 0 });

  await placeOrder(page, "Nothing");

  await expect(page.getByRole("status")).toContainText("Order placed");
  await expectShop(page, { stock: 1, charges: 1, refunds: 0, orders: 1 });
  await expectSteps(page, { reserve: "done", charge: "done", confirm: "done" });
});

test("a declined card puts the mug back, and the card is not charged", async ({ page }) => {
  await page.goto(`/checkout/${uniqueCheckoutId("declined")}`);

  await placeOrder(page, "The card is declined");

  await expect(failure(page)).toHaveText("The card was declined");
  await expectShop(page, { stock: 2, charges: 0, refunds: 0, orders: 0 });
  await expectSteps(page, { reserve: "compensated", charge: "pending", confirm: "pending" });
});

test("when the last step throws, the charge is refunded and the mug put back", async ({ page }) => {
  await page.goto(`/checkout/${uniqueCheckoutId("confirm")}`);

  await placeOrder(page, "The order service is down");

  // The thrown error's own message stays on the server.
  await expect(failure(page)).toContainText("the steps before it were undone");
  await expectShop(page, { stock: 2, charges: 1, refunds: 1, orders: 0 });
  await expectSteps(page, { reserve: "compensated", charge: "compensated", confirm: "pending" });
});

test("when the stock runs out, the next order fails at the first step", async ({ page }) => {
  await page.goto(`/checkout/${uniqueCheckoutId("sold-out")}`);

  for (const stockLeft of [1, 0]) {
    await placeOrder(page, "Nothing");
    await expect(page.getByTestId("stock")).toHaveText(String(stockLeft));
  }
  await placeOrder(page, "Nothing");

  await expect(failure(page)).toHaveText("Sold out");
  await expectShop(page, { stock: 0, charges: 2, refunds: 0, orders: 2 });
  await expectSteps(page, { reserve: "pending", charge: "pending", confirm: "pending" });
});

test("a lost response is retried with the same mutation id: the card is charged once", async ({ page }) => {
  await page.goto(`/checkout/${uniqueCheckoutId("lost")}`);

  // The first call reaches the server and runs the saga; its answer is lost.
  let dropped = false;
  await page.route("**/checkout/**", async (route) => {
    if (!dropped && route.request().method() === "POST" && route.request().headers()["next-action"]) {
      dropped = true;
      await route.fetch();
      await route.abort("connectionreset");
      return;
    }
    await route.continue();
  });

  await placeOrder(page, "Nothing");

  await expect(page.getByRole("status")).toContainText("Order placed");
  expect(dropped).toBe(true);
  await expectShop(page, { stock: 1, charges: 1, refunds: 0, orders: 1 });
});
