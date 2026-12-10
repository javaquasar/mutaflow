// What the README promises about the browser, in Chromium, Firefox and WebKit:
// the outbox survives going offline, a lost answer and a reload, and two tabs
// do not send a change twice; tabs see each other's runs and the runs of a
// closed tab end; `tabs: true` holds across tabs and is let go when a tab
// closes; one tab polls for all.
import { expect, test } from "@playwright/test";

const server = async (request) => (await request.get("/api/state")).json();

async function open(context, tab = "a") {
  const page = await context.newPage();
  await page.goto(`/?tab=${tab}`);
  await page.waitForFunction(() => window.ready === true);
  return page;
}

test.beforeEach(async ({ request }) => {
  await request.post("/api/reset");
});

test("a change made offline waits in IndexedDB across a reload, and is applied once when the browser is back online", async ({
  context,
  request,
}) => {
  const page = await open(context);
  // The connection drops for the API (the page itself stays loadable, as a cached app would be).
  await page.route("**/api/apply", (route) => route.abort("internetdisconnected"));
  const result = await page.evaluate(() => window.app.run("save", { key: "note", value: "Written offline" }));
  expect(result).toMatchObject({ status: "error", queued: true });

  await page.reload();
  await page.waitForFunction(() => window.ready === true);
  expect(await page.evaluate(() => window.app.pending())).toBe(1);
  expect((await server(request)).log).toEqual([]);

  // The browser goes offline and comes back: its own online event sends the change.
  await context.setOffline(true);
  await page.unroute("**/api/apply");
  await context.setOffline(false);
  await expect.poll(() => page.evaluate(() => window.app.pending())).toBe(0);
  const state = await server(request);
  expect(state.values.note).toBe("Written offline");
  expect(Object.values(state.applied)).toEqual([1]);
});

test("an answer lost on the way back is sent again with the same mutation id, and applied once", async ({ page, request }) => {
  await page.goto("/");
  await page.waitForFunction(() => window.ready === true);
  // The server applies it; the browser never sees the answer.
  await page.route("**/api/apply", async (route) => {
    await route.fetch();
    await route.abort("failed");
  });
  const result = await page.evaluate(() => window.app.run("save", { key: "note", value: "Once" }));
  expect(result.queued).toBe(true);
  await page.unroute("**/api/apply");

  await page.evaluate(() => window.app.flush());
  expect(await page.evaluate(() => window.app.pending())).toBe(0);
  const state = await server(request);
  const [mutationId] = Object.keys(state.requests);
  expect(state.requests[mutationId]).toBe(2);
  expect(state.applied[mutationId]).toBe(1);
  expect(state.log).toHaveLength(1);
});

test("two tabs with one outbox: back online, each change is sent by one tab only", async ({ context, request }) => {
  const first = await open(context, "a");
  const second = await open(context, "b");
  await context.setOffline(true);
  for (const [page, values] of [
    [first, ["a1", "a2", "a3"]],
    [second, ["b1", "b2"]],
  ]) {
    for (const value of values) await page.evaluate((value) => window.app.run("save", { key: value, value }), value);
  }
  await expect.poll(() => first.evaluate(() => window.app.pending())).toBe(5);

  await context.setOffline(false);
  await expect.poll(async () => (await server(request)).log.length).toBe(5);
  await expect.poll(() => second.evaluate(() => window.app.pending())).toBe(0);
  const state = await server(request);
  expect(Object.values(state.requests), "no change was sent twice").toEqual([1, 1, 1, 1, 1]);
});

test("a tab sees the runs of another, and the runs in flight of a tab that closes end there", async ({ context, browserName }) => {
  // Playwright's WebKit (on Windows and on Linux in CI) keeps running the scripts of a
  // page closed with a request in flight: the request goes on and the page keeps its
  // Web Lock, so to the other tabs it is not closed.
  test.fixme(browserName === "webkit", "a page closed mid-request keeps running in Playwright's WebKit");
  const first = await open(context, "a");
  const second = await open(context, "b");
  await first.evaluate(() => window.app.start("save", { key: "slow", value: 1, delayMs: 5_000 }));
  await expect.poll(() => second.evaluate(() => window.app.otherTabsRuns().map((event) => event.type))).toContain("flow:start");

  await first.close({ runBeforeUnload: true });
  await expect.poll(() => second.evaluate(() => window.app.otherTabsRuns().at(-1)?.type)).toBe("flow:cancelled");
});

test("tabs: true with drop: a payment in flight in one tab drops the click in another, and a closed tab lets go", async ({ context }) => {
  const first = await open(context, "a");
  const second = await open(context, "b");
  await first.evaluate(() => window.app.start("pay", { key: "order-1", value: "paid", delayMs: 1_500 }));
  await first.waitForTimeout(200);
  expect(await second.evaluate(() => window.app.run("pay", { key: "order-1", value: "paid" }))).toMatchObject({
    status: "cancelled",
    error: { name: "MutationSkippedError", reason: "busy" },
  });
  expect(await first.evaluate(() => window.app.last)).toMatchObject({ status: "success" });

  // A tab closed with a payment in flight gives the lock back.
  await first.evaluate(() => window.app.start("pay", { key: "order-2", value: "paid", delayMs: 10_000 }));
  await first.waitForTimeout(200);
  await first.close();
  await expect
    .poll(() => second.evaluate(() => window.app.run("pay", { key: "order-2", value: "paid" }).then((result) => result.status)), {
      timeout: 10_000,
    })
    .toBe("success");
});

test("tabs: true with queue: the runs of two tabs take turns, one at a time", async ({ context, request }) => {
  const first = await open(context, "a");
  const second = await open(context, "b");
  const runs = (page, tab) =>
    page.evaluate(
      (tab) => Promise.all([1, 2, 3].map((n) => window.app.run("queued", { key: "doc", value: `${tab}${n}`, delayMs: 100 }))),
      tab,
    );
  const results = (await Promise.all([runs(first, "a"), runs(second, "b")])).flat();
  expect(results.map((result) => result.status)).toEqual(Array(6).fill("success"));
  const state = await server(request);
  expect(state.maxInFlight.doc).toBe(1);
  // Only this test's key: a request of an earlier test may still land.
  expect(state.log.filter((entry) => entry.key === "doc")).toHaveLength(6);
});

test("polling: one tab polls for all, the others get its answers, and another takes over when it closes", async ({ context, request }) => {
  const first = await open(context, "a");
  const second = await open(context, "b");
  await first.evaluate(() => window.app.poll());
  await first.waitForTimeout(300);
  await second.evaluate(() => window.app.poll());
  await first.waitForTimeout(600);

  const polled = (await server(request)).polls.map((poll) => poll.tab);
  expect(new Set(polled)).toEqual(new Set(["a"]));

  await first.evaluate(() => window.app.run("save", { key: "news", value: 1 }));
  await expect.poll(() => second.evaluate(() => window.app.invalidated.length)).toBe(1);

  await request.post("/api/reset");
  await first.close();
  await expect.poll(async () => (await server(request)).polls.map((poll) => poll.tab)).toContain("b");
});
