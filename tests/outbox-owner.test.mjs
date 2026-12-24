// The outbox on a shared browser and across deployments: whose changes it
// sends, and what happens to a change queued by an older version of the app.
import test from "node:test";
import assert from "node:assert/strict";

import { z } from "zod";

import { actionFailure, createFlow, createResourceStore, runFlow } from "../packages/mutaflow/dist/index.js";
import { defineMutation } from "../packages/mutaflow/dist/next.js";
import { createMemoryIdempotencyStore, createMutationAction } from "../packages/mutaflow/dist/next/server.js";
import { createMemoryOutboxStorage, createMutationOutbox } from "../packages/mutaflow/dist/outbox.js";

const cache = { updateTag() {}, revalidateTag() {}, revalidatePath() {} };

/** One browser that several people use: the session is a cookie, the storage is shared. */
function createBrowser() {
  const browser = { session: "ann", online: false, saved: [], storage: createMemoryOutboxStorage() };
  browser.flow = createFlow({
    name: "save",
    optimistic: { target: "notes", apply: (notes, input) => [...notes, input.title] },
    action: async (input) => {
      if (!browser.online) throw new TypeError("Failed to fetch");
      browser.saved.push([browser.session, input.title]);
      return {};
    },
  });
  browser.open = (options = {}) => {
    const store = createResourceStore({ notes: [] });
    const outbox = createMutationOutbox({
      storage: browser.storage,
      flows: [browser.flow],
      store,
      owner: () => browser.session,
      retryDelayMs: () => 0,
      ...options,
    });
    return { store, outbox, save: (title) => runFlow(browser.flow, { title }, { outbox, store }) };
  };
  return browser;
}

/** An entry as a page of an earlier version left it. */
const queued = (fields = {}) => ({
  mutationId: "m1",
  flowName: "save",
  flowId: "f1",
  input: { title: "Old shape" },
  notBefore: 0,
  createdAt: Date.now(),
  attempts: 1,
  nextAttemptAt: 0,
  ...fields,
});

test("owner: a change waits while another user is signed in, and is sent once its user is back", async () => {
  const browser = createBrowser();
  const { store, outbox, save } = browser.open();
  assert.equal((await save("Ann's note")).queued, true);
  assert.equal(outbox.getSnapshot()[0].owner, "ann");
  assert.deepEqual(store.get("notes"), ["Ann's note"]);

  // Ann signs out and Bob signs in, without a page load.
  browser.session = "bob";
  await outbox.refresh();
  assert.deepEqual(outbox.getSnapshot(), [], "Bob does not see what Ann wrote");
  assert.deepEqual(store.get("notes"), []);

  browser.online = true;
  const flushed = await outbox.flush({ force: true });
  assert.deepEqual({ settled: flushed.settled, otherOwners: flushed.otherOwners }, { settled: 0, otherOwners: 1 });
  assert.deepEqual(browser.saved, []);
  await save("Bob's note");

  browser.session = "ann";
  browser.online = false;
  await outbox.refresh();
  assert.deepEqual(
    store.get("notes").filter((title) => title === "Ann's note"),
    ["Ann's note"],
    "shown to Ann again",
  );

  browser.online = true;
  await outbox.flush();
  assert.deepEqual(browser.saved, [
    ["bob", "Bob's note"],
    ["ann", "Ann's note"],
  ]);
  assert.equal(browser.storage.size(), 0);
});

test("owner: a new page of another user does not show or send the change either", async () => {
  const browser = createBrowser();
  await browser.open().save("Ann's note");
  browser.session = "bob";
  browser.online = true;
  const page = browser.open();
  await page.outbox.flush();
  assert.deepEqual([page.store.get("notes"), page.outbox.getSnapshot(), browser.saved], [[], [], []]);
});

test("owner: a change made with nobody signed in, or before `owner` was used, is not sent as a user", async () => {
  const browser = createBrowser();
  browser.session = undefined;
  await browser.open().save("signed out");
  browser.online = true;

  browser.session = "bob";
  assert.equal((await browser.open().outbox.flush()).otherOwners, 1);
  browser.session = null;
  assert.equal((await browser.open().outbox.flush()).settled, 1);
  assert.deepEqual(browser.saved, [[null, "signed out"]]);
});

test("owner: a change keeps its owner when the outbox sends it again and fails", async () => {
  const browser = createBrowser();
  const { outbox, save } = browser.open();
  await save("Ann's note");
  await outbox.flush();
  assert.deepEqual([outbox.getSnapshot()[0].owner, outbox.getSnapshot()[0].attempts], ["ann", 2]);
});

test("owner: an old change of another user is dropped only when that user is back", async () => {
  const browser = createBrowser();
  await browser.open().save("Ann's note");
  const dropped = [];
  const later = { now: () => Date.now() + 25 * 60 * 60 * 1000, onDrop: (entry) => dropped.push(entry.owner) };

  browser.session = "bob";
  await browser.open(later).outbox.flush();
  assert.deepEqual(dropped, []);
  browser.session = "ann";
  await browser.open(later).outbox.flush();
  assert.deepEqual(dropped, ["ann"]);
});

/** The app after a deployment that renamed `title` to `heading`. */
function deploy({ show = (notes, input) => [...notes, input.heading], ...options } = {}, entries = [queued()]) {
  const saved = [];
  const failed = [];
  const storage = createMemoryOutboxStorage();
  entries.forEach((entry) => storage.put(entry));
  const save = defineMutation({ name: "save", input: z.object({ heading: z.string() }) });
  const flow = save.client(
    createMutationAction(save, async (input) => (saved.push(input), input), cache),
    { optimistic: { target: "notes", apply: show } },
  );
  const store = createResourceStore({ notes: [] });
  const outbox = createMutationOutbox({
    storage,
    flows: [flow],
    store,
    onFailure: (entry, error) => failed.push([entry.input, error.code]),
    ...options,
  });
  return { saved, failed, storage, store, outbox };
}

const upgrade = ({ input }) => ({ heading: input.title });

test("version: `upgrade` brings a change of an older version into today's shape before it is shown and sent", async () => {
  const seen = [];
  const app = deploy({ version: 2, upgrade: (entry) => (seen.push(entry.version), upgrade(entry)) });
  await app.outbox.refresh();
  assert.deepEqual(app.store.get("notes"), ["Old shape"]);
  assert.deepEqual(app.outbox.getSnapshot()[0].input, { heading: "Old shape" });
  assert.deepEqual(app.storage.list()[0].input, { title: "Old shape" }, "kept as it was until it is sent");

  await app.outbox.flush();
  assert.deepEqual([app.saved, app.failed, app.storage.size()], [[{ heading: "Old shape" }], [], 0]);
  assert.ok(seen.every((version) => version === undefined));
});

test("version: an entry of the same version is not upgraded; one of a newer version waits for newer code", async () => {
  const same = queued({ mutationId: "same", flowId: "same", input: { heading: "Same" }, version: 2 });
  const newer = queued({ mutationId: "newer", flowId: "newer", input: { subject: "Newer" }, version: 3 });
  const app = deploy({ version: 2, upgrade: () => assert.fail("not called") }, [same, newer]);
  const { settled, waiting } = await app.outbox.flush({ force: true });
  assert.deepEqual({ settled, waiting }, { settled: 1, waiting: 1 });
  assert.deepEqual(app.saved, [{ heading: "Same" }]);
  assert.equal(app.storage.list()[0].mutationId, "newer");
});

test("version: when `upgrade` throws, the entry is kept, reported once, and dropped when it is too old", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  let now = Date.now();
  const dropped = [];
  const app = deploy({
    version: 2,
    now: () => now,
    onDrop: (entry) => dropped.push(entry.input),
    upgrade: () => {
      throw new Error("cannot");
    },
  });
  assert.equal((await app.outbox.flush()).waiting, 1);
  assert.equal((await app.outbox.flush()).waiting, 1);
  assert.equal(logged.mock.callCount(), 1);
  assert.deepEqual([app.saved, app.failed, app.outbox.getSnapshot().length], [[], [], 1]);

  now += 25 * 60 * 60 * 1000;
  assert.equal((await app.outbox.flush()).dropped, 1);
  assert.deepEqual(dropped, [{ title: "Old shape" }]);
});

test("onFailure: a change the server refuses is reported with what the user entered", async (t) => {
  t.mock.method(console, "error", () => {});
  const app = deploy();
  await app.outbox.flush();
  assert.deepEqual([app.saved, app.failed, app.storage.size()], [[], [[{ title: "Old shape" }, "invalid_input"]], 0]);

  // A callback that throws does not stop the flush.
  const broken = deploy({
    onFailure: () => {
      throw new Error("toast");
    },
  });
  assert.equal((await broken.outbox.flush()).settled, 1);
});

test("a change whose optimistic update throws was not sent: it stays, and is not reported as failed", async (t) => {
  t.mock.method(console, "error", () => {});
  const app = deploy({ show: (notes, input) => [...notes, input.heading.toUpperCase()] });
  const { settled, waiting } = await app.outbox.flush();
  assert.deepEqual({ settled, waiting, failed: app.failed, left: app.storage.size() }, { settled: 0, waiting: 1, failed: [], left: 1 });
});

test("onFailure: not for a change that was saved or stays queued", async () => {
  const failed = [];
  const run = async (action) => {
    const storage = createMemoryOutboxStorage();
    storage.put(queued());
    const flow = createFlow({ name: "save", action });
    await createMutationOutbox({ storage, flows: [flow], onFailure: (_, error) => failed.push(error.code) }).flush();
    return storage.size();
  };
  assert.equal(await run(async () => ({})), 0);
  assert.equal(await run(async () => Promise.reject(new TypeError("Failed to fetch"))), 1);
  assert.equal(await run(async () => actionFailure({ code: "invalid_output", message: "Saved" })), 0);
  assert.deepEqual(failed, []);
  assert.equal(await run(async () => actionFailure({ code: "conflict", message: "Newer" })), 0);
  assert.deepEqual(failed, ["conflict"]);
});

test("version: a change the server had received in its old shape is not made twice", async () => {
  const store = createMemoryIdempotencyStore();
  const made = [];
  const save = defineMutation({ name: "save", input: z.looseObject({}) });
  const action = createMutationAction(save, async (input) => (made.push(input), {}), cache, { idempotency: { store } });
  // The old page sent it; the answer was lost.
  await action({ title: "Old shape" }, { mutationId: "m1" });

  const storage = createMemoryOutboxStorage();
  storage.put(queued());
  const failed = [];
  const flow = createFlow({ name: "save", action });
  await createMutationOutbox({ storage, flows: [flow], version: 2, upgrade, onFailure: (_, error) => failed.push(error.code) }).flush();
  assert.deepEqual([made.length, failed], [1, ["idempotency_key_reused"]]);
});
