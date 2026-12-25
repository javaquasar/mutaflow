// The outbox: runs that survive a reload or a lost connection, sent again
// with the same mutation id so that the server applies them once.
import test from "node:test";
import assert from "node:assert/strict";

import { IDBFactory } from "fake-indexeddb";

import "./helpers/web-locks.mjs";
import { actionFailure, createFlow, createMutationEventStore, runFlow } from "../packages/mutaflow/dist/index.js";
import { createMemoryIdempotencyStore, withFlowContract } from "../packages/mutaflow/dist/next/server.js";
import {
  createIndexedDbOutboxStorage,
  createLocalStorageOutboxStorage,
  createMemoryOutboxStorage,
  createMutationOutbox,
} from "../packages/mutaflow/dist/outbox.js";

const offline = () => new TypeError("Failed to fetch");

/** A clock the test moves by hand. */
function createClock(start = 1_000_000) {
  let time = start;
  return { now: () => time, advance: (ms) => (time += ms) };
}

/** An action that fails like a lost connection while `online` is false, and records its calls. */
function createServer() {
  const calls = [];
  const server = {
    online: true,
    calls,
    action: async (input, context) => {
      calls.push({ input, mutationId: context.mutationId });
      if (!server.online) throw offline();
      return { saved: input.title };
    },
  };
  return server;
}

test("a run that fails without an answer is queued, then sent again with the same mutation id", async () => {
  const server = createServer();
  const flow = createFlow({ name: "saveNote", action: server.action });
  const storage = createMemoryOutboxStorage();
  const events = createMutationEventStore();
  const outbox = createMutationOutbox({ storage, flows: [flow], events, retryDelayMs: () => 0 });

  server.online = false;
  const run = await runFlow(flow, { title: "Draft" }, { outbox, events });

  assert.equal(run.status, "error");
  assert.equal(run.queued, true);
  assert.equal(storage.size(), 1);
  const [entry] = outbox.getSnapshot();
  assert.equal(entry.attempts, 1);
  assert.equal(entry.lastError, "Failed to fetch");
  assert.deepEqual(entry.input, { title: "Draft" });
  assert.ok(events.getEvents().some((event) => event.type === "flow:queued" && event.mutationId === entry.mutationId));

  server.online = true;
  const flushed = await outbox.flush();

  assert.deepEqual({ settled: flushed.settled, deferred: flushed.deferred }, { settled: 1, deferred: 0 });
  assert.equal(storage.size(), 0);
  assert.equal(server.calls.length, 2);
  assert.equal(server.calls[0].mutationId, server.calls[1].mutationId);
  assert.equal(outbox.getSnapshot().length, 0);
});

test("a run is recorded while its action runs and forgotten once the server answers", async () => {
  const storage = createMemoryOutboxStorage();
  let sizeDuringAction = -1;
  const flow = createFlow({
    name: "save",
    action: async () => {
      sizeDuringAction = storage.size();
      return "ok";
    },
  });
  const outbox = createMutationOutbox({ storage, flows: [flow] });

  const run = await runFlow(flow, {}, { outbox });

  assert.equal(run.status, "success");
  assert.equal(run.queued, undefined);
  assert.equal(sizeDuringAction, 1);
  assert.equal(storage.size(), 0);
});

test("an answer from the server ends the run for good, even a failure", async () => {
  const storage = createMemoryOutboxStorage();
  const flow = createFlow({
    name: "rename",
    action: async () => ({ kind: "mutaflow.action-failure", message: "Taken", code: "conflict", fieldErrors: {}, formErrors: ["Taken"] }),
  });
  const outbox = createMutationOutbox({ storage, flows: [flow] });

  const run = await runFlow(flow, {}, { outbox });

  assert.equal(run.status, "error");
  assert.equal(run.error.code, "conflict");
  assert.equal(run.queued, undefined);
  assert.equal(storage.size(), 0);
});

test("retries come first; only a run that used them all is queued", async () => {
  const server = createServer();
  server.online = false;
  const flow = createFlow({ name: "save", action: server.action });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow] });

  const run = await runFlow(flow, { title: "x" }, { outbox, retries: 2 });

  assert.equal(run.attempts, 3);
  assert.equal(run.queued, true);
  assert.equal(outbox.getSnapshot()[0].attempts, 1);
});

test("a change taken back in its undo window is never recorded as due, and never sent", async () => {
  const server = createServer();
  const storage = createMemoryOutboxStorage();
  const flow = createFlow({ name: "deleteNote", undo: { delayMs: 10_000 }, action: server.action });
  const outbox = createMutationOutbox({ storage, flows: [flow] });
  const controller = new AbortController();

  const pending = runFlow(flow, { title: "x" }, { outbox, signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 20));

  const [entry] = outbox.getSnapshot();
  assert.ok(entry.notBefore >= Date.now() + 9_000, "recorded with the end of its undo window");

  controller.abort();
  const run = await pending;

  assert.equal(run.status, "cancelled");
  assert.equal(storage.size(), 0);
  assert.equal(server.calls.length, 0);
});

test("a change whose page closed within the undo window is sent once the window has passed", async () => {
  const server = createServer();
  const clock = createClock();
  const storage = createMemoryOutboxStorage();
  const flow = createFlow({ name: "deleteNote", undo: { delayMs: 5_000 }, action: server.action });
  // What a page that was closed 1 s into its undo window left behind.
  storage.put({
    mutationId: "m-closed",
    flowName: "deleteNote",
    flowId: "flow_closed",
    input: { title: "Old note" },
    createdAt: clock.now() - 1_000,
    notBefore: clock.now() + 4_000,
    nextAttemptAt: clock.now() + 4_000,
    attempts: 0,
  });
  const outbox = createMutationOutbox({ storage, flows: [flow], now: clock.now });

  assert.equal((await outbox.flush()).waiting, 1);
  assert.equal(server.calls.length, 0);

  clock.advance(4_000);
  const started = Date.now();
  const flushed = await outbox.flush();

  assert.equal(flushed.settled, 1);
  assert.deepEqual(server.calls, [{ input: { title: "Old note" }, mutationId: "m-closed" }]);
  assert.ok(Date.now() - started < 1_000, "sent without waiting for the undo window again");
  assert.equal(storage.size(), 0);
});

test("a queued run waits for its next attempt, with growing delays", async () => {
  const server = createServer();
  server.online = false;
  const clock = createClock();
  const flow = createFlow({ name: "save", action: server.action });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow], now: clock.now });

  await runFlow(flow, { title: "x" }, { outbox });
  assert.equal(outbox.getSnapshot()[0].nextAttemptAt, clock.now() + 1_000);

  assert.equal((await outbox.flush()).waiting, 1);
  assert.equal(server.calls.length, 1);

  clock.advance(1_000);
  assert.equal((await outbox.flush()).deferred, 1);
  assert.equal(server.calls.length, 2);
  assert.equal(outbox.getSnapshot()[0].attempts, 2);
  assert.equal(outbox.getSnapshot()[0].nextAttemptAt, clock.now() + 2_000);
});

test("flush({ force: true }) sends entries waiting for their next attempt, not those in their undo window", async () => {
  const server = createServer();
  server.online = false;
  const clock = createClock();
  const flow = createFlow({ name: "save", action: server.action });
  const held = createFlow({ name: "held", action: server.action });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow, held], now: clock.now });

  await runFlow(flow, { title: "x" }, { outbox });
  // A run in its undo window, recorded by another page that was closed.
  await outbox.begin({
    mutationId: "m-held",
    flowName: "held",
    flowId: "f-held",
    input: {},
    notBefore: Date.now() + 60_000,
    createdAt: Date.now(),
  });
  server.online = true;

  assert.equal((await outbox.flush()).waiting, 2);
  const forced = await outbox.flush({ force: true });

  assert.deepEqual({ settled: forced.settled, waiting: forced.waiting }, { settled: 1, waiting: 1 });
  assert.equal(server.calls.length, 2);
});

test("a forced flush during a flush runs after it", async () => {
  const server = createServer();
  const flow = createFlow({ name: "save", action: server.action });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow] });

  const first = outbox.flush();
  assert.equal(outbox.flush(), first, "a plain call shares the flush in progress");
  const forced = outbox.flush({ force: true });

  assert.notEqual(forced, first);
  await Promise.all([first, forced]);
});

test("entries older than maxAgeMs are dropped, not sent", async () => {
  const server = createServer();
  server.online = false;
  const clock = createClock();
  const dropped = [];
  const flow = createFlow({ name: "save", action: server.action });
  const outbox = createMutationOutbox({
    storage: createMemoryOutboxStorage(),
    flows: [flow],
    now: clock.now,
    maxAgeMs: 60_000,
    onDrop: (entry, reason) => dropped.push([entry.flowName, reason]),
  });

  await runFlow(flow, { title: "x" }, { outbox });
  clock.advance(61_000);
  server.online = true;

  assert.equal((await outbox.flush()).dropped, 1);
  assert.deepEqual(dropped, [["save", "expired"]]);
  assert.equal(server.calls.length, 1);
});

test("entries of flows the outbox does not know wait instead of failing", async () => {
  const storage = createMemoryOutboxStorage();
  storage.put({
    mutationId: "m-1",
    flowName: "renamedLater",
    flowId: "f",
    input: {},
    createdAt: Date.now(),
    notBefore: 0,
    nextAttemptAt: 0,
    attempts: 1,
  });
  const outbox = createMutationOutbox({ storage, flows: [] });

  assert.equal((await outbox.flush()).unknown, 1);
  assert.equal(storage.size(), 1);
});

test("a flush leaves alone a run that is still in flight in this page", async () => {
  let release;
  const calls = [];
  const flow = createFlow({
    name: "slow",
    action: async (input, context) => {
      calls.push(context.mutationId);
      await new Promise((resolve) => (release = resolve));
      return "ok";
    },
  });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow] });

  const pending = runFlow(flow, {}, { outbox });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const flushed = await outbox.flush();
  release();
  await pending;

  assert.equal(flushed.waiting, 1);
  assert.equal(calls.length, 1);
});

test("two tabs sharing the storage send each entry from one tab only", async () => {
  const server = createServer();
  const storage = createMemoryOutboxStorage();
  const flow = createFlow({ name: "save", action: server.action });
  for (const id of ["m-1", "m-2"]) {
    storage.put({
      mutationId: id,
      flowName: "save",
      flowId: id,
      input: { title: id },
      createdAt: Date.now(),
      notBefore: 0,
      nextAttemptAt: 0,
      attempts: 1,
    });
  }
  // Two outboxes over one storage and the real Web Locks of this process: two tabs.
  const tabA = createMutationOutbox({ storage, flows: [flow], name: "tabs-test" });
  const tabB = createMutationOutbox({ storage, flows: [flow], name: "tabs-test" });

  const [a, b] = await Promise.all([tabA.flush(), tabB.flush()]);

  assert.equal([a, b].filter((result) => result.skipped).length, 1);
  assert.equal(a.settled + b.settled, 2);
  assert.deepEqual(server.calls.map((call) => call.mutationId).sort(), ["m-1", "m-2"]);
});

test("with idempotency on the server, a lost response and a flush apply the mutation once", async () => {
  let handlerRuns = 0;
  let loseResponse = true;
  const serverAction = withFlowContract(
    {},
    async (input) => {
      handlerRuns += 1;
      return { id: `note-${handlerRuns}`, title: input.title };
    },
    {},
    { name: "createNote", idempotency: { store: createMemoryIdempotencyStore() } },
  );
  const flow = createFlow({
    name: "createNote",
    action: async (input, context) => {
      const result = await serverAction(input, { mutationId: context.mutationId });
      // The server applied it, but the response never arrived.
      if (loseResponse) throw offline();
      return result;
    },
  });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow], retryDelayMs: () => 0 });

  const first = await runFlow(flow, { title: "Groceries" }, { outbox });
  assert.equal(first.queued, true);

  loseResponse = false;
  assert.equal((await outbox.flush()).settled, 1);
  assert.equal(handlerRuns, 1);
});

test("the outbox notifies subscribers when entries change", async () => {
  const server = createServer();
  server.online = false;
  const flow = createFlow({ name: "save", action: server.action });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow], retryDelayMs: () => 0 });
  const sizes = [];
  const unsubscribe = outbox.subscribe(() => sizes.push(outbox.getSnapshot().length));

  await runFlow(flow, {}, { outbox });
  server.online = true;
  await outbox.flush();
  unsubscribe();

  assert.ok(sizes.includes(1));
  assert.equal(sizes.at(-1), 0);
  const snapshot = outbox.getSnapshot();
  assert.equal(outbox.getSnapshot(), snapshot, "the snapshot is stable between changes");
});

test("a storage that cannot record the run fails it before the action is called", async () => {
  let called = false;
  const flow = createFlow({
    name: "save",
    action: async () => {
      called = true;
    },
  });
  const outbox = createMutationOutbox({
    storage: {
      list: () => [],
      put: () => {
        throw new Error("QuotaExceededError");
      },
      delete: () => {},
    },
    flows: [flow],
  });

  const run = await runFlow(flow, {}, { outbox });

  assert.equal(run.status, "error");
  assert.match(run.error.message, /Quota/);
  assert.equal(called, false);
});

test("IndexedDB storage keeps entries by structured clone and shares them between instances", async () => {
  const indexedDB = new IDBFactory();
  const first = createIndexedDbOutboxStorage({ indexedDB, database: "outbox-test" });
  const entry = {
    mutationId: "m-1",
    flowName: "save",
    flowId: "f",
    input: { due: new Date("2026-12-24T00:00:00Z"), tags: new Set(["a"]) },
    createdAt: 1,
    notBefore: 0,
    nextAttemptAt: 0,
    attempts: 0,
  };

  await first.put(entry);
  // Another "tab" opening the same database.
  const second = createIndexedDbOutboxStorage({ indexedDB, database: "outbox-test" });
  const [stored] = await second.list();

  assert.ok(stored.input.due instanceof Date);
  assert.equal(stored.input.due.toISOString(), "2026-12-24T00:00:00.000Z");
  assert.ok(stored.input.tags.has("a"));

  await second.put({ ...entry, attempts: 2 });
  assert.equal((await first.list())[0].attempts, 2);
  await first.delete("m-1");
  assert.deepEqual(await second.list(), []);
});

test("localStorage storage keeps entries as JSON and ignores damaged data", async () => {
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
  const outboxStorage = createLocalStorageOutboxStorage({ storage, key: "outbox" });
  const entry = {
    mutationId: "m-1",
    flowName: "save",
    flowId: "f",
    input: { title: "x" },
    createdAt: 1,
    notBefore: 0,
    nextAttemptAt: 0,
    attempts: 0,
  };

  outboxStorage.put(entry);
  outboxStorage.put({ ...entry, attempts: 1 });
  assert.deepEqual(outboxStorage.list(), [{ ...entry, attempts: 1 }]);
  outboxStorage.delete("m-1");
  assert.deepEqual(outboxStorage.list(), []);

  data.set("outbox", "{not json");
  assert.deepEqual(outboxStorage.list(), []);
});

test("start() flushes at once and when the browser comes back online", async () => {
  const server = createServer();
  server.online = false;
  const flow = createFlow({ name: "save", action: server.action });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow], retryDelayMs: () => 0 });
  await runFlow(flow, { title: "x" }, { outbox });

  const target = new EventTarget();
  const previous = { add: globalThis.addEventListener, remove: globalThis.removeEventListener };
  globalThis.addEventListener = target.addEventListener.bind(target);
  globalThis.removeEventListener = target.removeEventListener.bind(target);

  try {
    const stop = outbox.start({ intervalMs: 60_000 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(outbox.getSnapshot().length, 1, "still offline");

    server.online = true;
    target.dispatchEvent(new Event("online"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    stop();

    assert.equal(outbox.getSnapshot().length, 0);
  } finally {
    globalThis.addEventListener = previous.add;
    globalThis.removeEventListener = previous.remove;
  }
});

test("a change whose first call is still running, or died with its server, stays queued until it is decided", async () => {
  const clock = createClock();
  const answers = [
    () => {
      throw new TypeError("Failed to fetch");
    },
    () => actionFailure({ code: "mutation_in_progress" }),
    () => actionFailure({ code: "rate_limited", retryAfterMs: 60_000 }),
    () => ({ id: 1 }),
  ];
  const ids = [];
  const flow = createFlow({
    name: "buy",
    action: async (_input, context) => {
      ids.push(context.mutationId);
      return answers.shift()();
    },
  });
  const storage = createMemoryOutboxStorage();
  const outbox = createMutationOutbox({ storage, flows: [flow], now: clock.now });

  assert.equal((await runFlow(flow, {}, { outbox })).queued, true);
  clock.advance(1_000);
  assert.equal((await outbox.flush()).deferred, 1);
  clock.advance(2_000);
  assert.equal((await outbox.flush()).deferred, 1);
  clock.advance(59_000);
  assert.equal((await outbox.flush()).waiting, 1, "the rate limit says when to come back");
  clock.advance(1_000);
  assert.equal((await outbox.flush()).settled, 1);

  assert.equal(storage.size(), 0);
  assert.equal(new Set(ids).size, 1);
  assert.equal(ids.length, 4);
});

test("a rate limit on a run of the user's own is an answer", async () => {
  const flow = createFlow({ name: "buy", action: async () => actionFailure({ code: "rate_limited", retryAfterMs: 1_000 }) });
  const storage = createMemoryOutboxStorage();
  const run = await runFlow(flow, {}, { outbox: createMutationOutbox({ storage, flows: [flow] }) });

  assert.equal(run.queued, undefined);
  assert.equal(storage.size(), 0);
});
