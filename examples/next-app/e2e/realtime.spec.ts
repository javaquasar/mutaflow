import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { expect, test, type Browser, type Page } from "@playwright/test";
import { createInvalidationHub } from "mutaflow/realtime";

// mutaflow/realtime: each successful mutation is broadcast (lib/realtime.ts,
// broadcast on the action client) and every other open page refreshes
// (LiveRefresh). Two browser contexts are two users, each with a cookie.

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

// Opens the page as a new user and waits until its stream is open, so no
// message is published before it listens.
async function openAsUser(browser: Browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const stream = page.waitForResponse((response) => response.url().endsWith("/api/invalidations"));
  await page.goto("/");
  expect((await stream).headers()["content-type"]).toContain("text/event-stream");
  return { context, page };
}

test("a todo another user creates shows without a reload, and their own page does not refresh twice", async ({ browser }) => {
  const ann = await openAsUser(browser);
  const bob = await openAsUser(browser);
  const title = uniqueTitle("Live");

  await createTodo(ann.page, title);
  await expect(savedRow(ann.page, title)).toHaveCount(1);

  await expect(savedRow(bob.page, title)).toHaveCount(1);
  await expect(bob.page.getByTestId("live-status")).toHaveText("Live: 1 change from other users");
  // Ann's page skips its own mutation: its invalidations were applied already.
  await expect(ann.page.getByTestId("live-status")).toHaveText("Live: no changes from other users yet");

  await ann.context.close();
  await bob.context.close();
});

test("a todo another user checks off is checked on the other page too", async ({ browser }) => {
  const ann = await openAsUser(browser);
  const bob = await openAsUser(browser);
  const title = uniqueTitle("Live toggle");

  await createTodo(ann.page, title);
  await expect(savedRow(bob.page, title)).toHaveCount(1);

  await ann.page.getByLabel(`Done: ${title}`).check();
  await expect(bob.page.getByLabel(`Done: ${title}`)).toBeChecked();

  await ann.context.close();
  await bob.context.close();
});

// Playwright's offline mode keeps a stream that is already open, so this test
// serves hub.sseResponse itself and drops the connection from the server
// side; Chromium's own EventSource reconnects.
test("a page whose stream dropped before any message gets what was published while it was down", async ({ page }) => {
  test.setTimeout(30_000);
  const hub = createInvalidationHub();
  const open = new Set<ServerResponse>();
  const lastEventIds: Array<string | undefined> = [];
  const server = createServer(async (req, res) => {
    if (req.url !== "/stream") {
      res.writeHead(200, { "content-type": "text/html" }).end(`<script>
        window.received = [];
        new EventSource("/stream").addEventListener("invalidate", (event) => window.received.push(JSON.parse(event.data).action));
      </script>`);
      return;
    }
    lastEventIds.push(req.headers["last-event-id"] as string | undefined);
    const abort = new AbortController();
    req.on("close", () => abort.abort());
    const response = hub.sseResponse(
      new Request(`http://localhost${req.url}`, { headers: req.headers as Record<string, string>, signal: abort.signal }),
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    open.add(res);
    res.on("close", () => open.delete(res));
    for await (const chunk of response.body!) res.write(chunk);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;

  try {
    await page.goto(`http://localhost:${port}/`);
    await expect.poll(() => open.size).toBe(1);

    // The connection drops before any message; one is published meanwhile.
    for (const res of open) res.socket?.destroy();
    await expect.poll(() => open.size).toBe(0);
    await hub.publish({ action: "while-down", invalidations: [{ kind: "tag", value: "todos.list" }] });

    // EventSource reconnects (retry: 3000) from the position the stream sent.
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { received: string[] }).received), { timeout: 15_000 })
      .toEqual(["while-down"]);
    expect(lastEventIds[0]).toBeUndefined();
    expect(lastEventIds[1]).toMatch(/^start-/);
  } finally {
    for (const res of open) res.socket?.destroy();
    server.close();
  }
});
