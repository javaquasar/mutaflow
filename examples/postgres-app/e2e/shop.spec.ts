import { randomUUID } from "node:crypto";

import { expect, test as base, type Page } from "@playwright/test";
import pg from "pg";

import { SERVERS, startServer } from "./servers";

const connectionString = process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";

type Customer = (server: string, live?: "stream" | "poll") => Promise<Page>;

const test = base.extend<{ shopId: string; customer: Customer }, { db: pg.Pool }>({
  db: [
    async ({}, use) => {
      const db = new pg.Pool({ connectionString, max: 2 });
      db.on("error", () => {});
      await use(db);
      await db.end();
    },
    { scope: "worker" },
  ],
  shopId: async ({}, use) => use(`e2e-${randomUUID().slice(0, 8)}`),
  /** A new customer on one of the servers, with the live updates connected. */
  customer: async ({ browser, shopId }, use) => {
    const pages: Page[] = [];
    await use(async (server, live = "stream") => {
      const page = await (await browser.newContext()).newPage();
      pages.push(page);
      const connected = page.waitForResponse((response) => response.url().includes(live === "poll" ? "/api/poll" : "/api/live"));
      await page.goto(`${server}/shop/${shopId}${live === "poll" ? "?live=poll" : ""}`);
      await connected;
      return page;
    });
    await Promise.all(pages.map((page) => page.context().close()));
  },
});

const stock = (page: Page) => page.getByTestId("stock");
const orders = (page: Page) => page.getByTestId("orders").getByRole("listitem");
const buy = (page: Page) => page.getByRole("button", { name: /buy a mug/i }).click();
const goWrong = (page: Page, scenario: string) => page.getByLabel("What goes wrong").selectOption(scenario);

/** What the database says about a shop. */
async function books(db: pg.Pool, shopId: string) {
  const { rows } = await db.query(
    `SELECT (SELECT stock FROM shops WHERE id = $1) AS stock,
            (SELECT count(*)::int FROM reservations WHERE shop = $1 AND NOT released) AS reserved,
            (SELECT count(*)::int FROM charges WHERE shop = $1 AND NOT refunded) AS paid,
            (SELECT count(*)::int FROM charges WHERE shop = $1 AND refunded) AS refunded,
            (SELECT count(*)::int FROM orders WHERE shop = $1) AS orders`,
    [shopId],
  );
  return rows[0];
}

for (const live of ["stream", "poll"] as const) {
  test(`a purchase on one server shows on a page of the other (${live})`, async ({ customer, shopId, db }) => {
    const ann = await customer(SERVERS.one);
    const bob = await customer(SERVERS.two, live);
    await expect(stock(bob)).toHaveText("3");

    await buy(ann);

    await expect(orders(ann)).toHaveCount(1);
    await expect(orders(bob)).toHaveCount(1);
    await expect(stock(bob)).toHaveText("2");
    expect(await books(db, shopId)).toEqual({ stock: 2, reserved: 1, paid: 1, refunded: 0, orders: 1 });
  });
}

test("a purchase that fails at its last step is undone, on every page", async ({ customer, shopId, db }) => {
  const ann = await customer(SERVERS.one);
  await goWrong(ann, "order-service-down");
  await buy(ann);
  await expect.poll(async () => (await books(db, shopId)).paid).toBe(1);
  // Bob opens the page while the mug is taken.
  const bob = await customer(SERVERS.two);

  await expect(ann.getByRole("alert").filter({ hasText: "undone" })).toBeVisible();
  await expect(stock(ann)).toHaveText("3");
  expect(await books(db, shopId)).toEqual({ stock: 3, reserved: 0, paid: 0, refunded: 1, orders: 0 });
  await expect(stock(bob)).toHaveText("3");
});

test("a declined card gives the mug back", async ({ customer, shopId, db }) => {
  const ann = await customer(SERVERS.one);
  await goWrong(ann, "card-declined");
  await buy(ann);
  await expect(ann.getByRole("alert").filter({ hasText: "declined" })).toBeVisible();
  expect(await books(db, shopId)).toEqual({ stock: 3, reserved: 0, paid: 0, refunded: 0, orders: 0 });
});

test("eight customers on two servers want three mugs: three get one", async ({ customer, shopId, db }) => {
  const customers = await Promise.all(Array.from({ length: 8 }, (_, i) => customer(i % 2 ? SERVERS.one : SERVERS.two, "poll")));
  await Promise.all(customers.map((page) => page.getByRole("button", { name: /buy/i }).dblclick()));

  await expect.poll(async () => (await books(db, shopId)).orders).toBe(3);
  for (const page of customers) {
    await expect(orders(page)).toHaveCount(3);
    await expect(stock(page)).toHaveText("0");
  }
  expect(await books(db, shopId)).toEqual({ stock: 0, reserved: 3, paid: 3, refunded: 0, orders: 3 });
});

test("the database drops every connection: open pages catch up, and the shop goes on", async ({ customer, shopId, db }) => {
  const ann = await customer(SERVERS.one);
  const bob = await customer(SERVERS.two);

  await db.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND datname = current_database()");
  await buy(ann);

  await expect(orders(ann)).toHaveCount(1);
  await expect(orders(bob)).toHaveCount(1);
  await buy(bob);
  await expect(orders(ann)).toHaveCount(2);
  expect(await books(db, shopId)).toEqual({ stock: 1, reserved: 2, paid: 2, refunded: 0, orders: 2 });
});

test("the server dies after the charge: the purchase goes on by itself, and is charged once", async ({ customer, shopId, db }) => {
  test.setTimeout(90_000);
  const server = await startServer(3242, { SHOP_FAULTS: "1" });
  const exited = new Promise((resolve) => server.process.once("exit", resolve));
  const ann = await customer(server.url);
  await goWrong(ann, "server-dies-after-charge");
  await buy(ann);
  await exited;
  expect(await books(db, shopId)).toEqual({ stock: 2, reserved: 1, paid: 1, refunded: 0, orders: 0 });
  await expect(ann.getByRole("status").filter({ hasText: "go on by itself" })).toBeVisible();

  const again = await startServer(3242, { SHOP_FAULTS: "1" });
  try {
    await expect(orders(ann)).toHaveCount(1, { timeout: 45_000 });
    await expect(ann.getByRole("status")).toHaveCount(0);
    expect(await books(db, shopId)).toEqual({ stock: 2, reserved: 1, paid: 1, refunded: 0, orders: 1 });
  } finally {
    again.process.kill("SIGKILL");
  }
});
