import { expect, test, type Page } from "@playwright/test";

// Every test pays its own order: any order id opens a fresh demo order.
function uniqueOrderId(label: string) {
  return `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

/** Counts server action calls: POST requests with a Next-Action header. */
function countActionCalls(page: Page) {
  const counter = { calls: 0 };
  page.on("request", (request) => {
    if (request.method() === "POST" && request.headers()["next-action"]) {
      counter.calls += 1;
    }
  });
  return counter;
}

// Errors shown on the page. Next.js also renders a route announcer with
// role="alert" outside <main>, which reads out the page title.
function pageAlert(page: Page) {
  return page.getByRole("main").getByRole("alert");
}

async function expectPaidOnce(page: Page) {
  await expect(page.getByRole("status")).toHaveText("Paid");
  await expect(page.getByTestId("order-status")).toHaveText("paid");
  await expect(page.getByTestId("charge-count")).toHaveText("1");
  await expect(pageAlert(page)).toHaveCount(0);
}

test("quick clicks on Pay send one request and charge the card once", async ({ page }) => {
  await page.goto(`/pay/${uniqueOrderId("clicks")}`);
  const counter = countActionCalls(page);
  const pay = page.getByRole("button", { name: /Pay \$42\.00|Paying…/ });

  await pay.click();
  await expect(pay).toHaveText("Paying…");
  // The flow drops these clicks while the payment is in flight.
  await pay.click();
  await pay.click();

  await expectPaidOnce(page);
  expect(counter.calls).toBe(1);

  await page.reload();
  await expectPaidOnce(page);
});

test("a retry after a lost response gets the first result instead of a second charge", async ({ page }) => {
  await page.goto(`/pay/${uniqueOrderId("lost")}`);

  // The first call reaches the server, which charges the card, but its
  // response never reaches the browser. The flow retries with the same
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

  await page.getByRole("button", { name: "Pay $42.00" }).click();

  // Without idempotency the retry would charge again, or fail with "already paid".
  await expectPaidOnce(page);
  expect(calls).toBe(2);
});

test("a retry that arrives while the first call still runs waits for it", async ({ page }) => {
  await page.goto(`/pay/${uniqueOrderId("slow")}`);

  // The first request fails on the browser's side right away, while the
  // server still charges the card (600 ms): the retry finds the mutation id
  // pending and waits for the result.
  let calls = 0;
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (request.method() !== "POST" || !request.headers()["next-action"]) {
      return route.continue();
    }
    calls += 1;
    if (calls === 1) {
      void route.fetch().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 100));
      return route.abort("failed");
    }
    return route.continue();
  });

  await page.getByRole("button", { name: "Pay $42.00" }).click();

  await expectPaidOnce(page);
  expect(calls).toBe(2);
});

test("paying the same order from a second tab is refused", async ({ page, context }) => {
  const orderId = uniqueOrderId("tabs");
  const second = await context.newPage();
  await page.goto(`/pay/${orderId}`);
  await second.goto(`/pay/${orderId}`);

  await page.getByRole("button", { name: "Pay $42.00" }).click();
  await expectPaidOnce(page);

  // The second tab still shows the order unpaid. Its payment is a new run with
  // a new mutation id: the server checks the order and refuses.
  await second.getByRole("button", { name: "Pay $42.00" }).click();
  await expect(pageAlert(second)).toHaveText("This order is already paid");

  await second.reload();
  await expectPaidOnce(second);
});
