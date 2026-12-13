// Edges of the outbox the main tests did not pin, found by mutation testing:
// the order entries are sent in, the age limit, ids created before a reload,
// the start() triggers, the lock name, and damaged storage.
import test from "node:test";
import assert from "node:assert/strict";

import { createFlow, createIdRegistry, runFlow } from "../packages/mutaflow/dist/index.js";
import { createLocalStorageOutboxStorage, createMemoryOutboxStorage, createMutationOutbox } from "../packages/mutaflow/dist/outbox.js";

const entry = (overrides) => ({
  mutationId: "m",
  flowName: "save",
  flowId: "f",
  input: {},
  createdAt: 1_000,
  notBefore: 0,
  nextAttemptAt: 0,
  attempts: 0,
  ...overrides,
});

/** A storage that lists its entries newest first, as a storage may. */
function reversedStorage() {
  const storage = createMemoryOutboxStorage();
  return { ...storage, list: async () => [...(await storage.list())].reverse() };
}

test("entries are sent and listed oldest first, whatever order the storage gives", async () => {
  const sent = [];
  const flow = createFlow({ name: "save", concurrency: "queue", action: async (input) => sent.push(input.n) });
  const storage = reversedStorage();
  for (const n of [1, 2, 3]) await storage.put(entry({ mutationId: `m-${n}`, flowId: `f-${n}`, input: { n }, createdAt: 1_000 + n }));
  const outbox = createMutationOutbox({ storage, flows: [flow], now: () => 2_000 });
  await outbox.refresh();
  assert.deepEqual(
    outbox.getSnapshot().map((item) => item.input.n),
    [1, 2, 3],
  );
  await outbox.flush();
  assert.deepEqual(sent, [1, 2, 3]);
});

test("an entry exactly maxAgeMs old is still sent; one a millisecond older is dropped", async () => {
  const sent = [];
  const flow = createFlow({ name: "save", action: async (input) => sent.push(input.n) });
  const storage = createMemoryOutboxStorage();
  await storage.put(entry({ mutationId: "m-1", input: { n: 1 }, createdAt: 1_000 }));
  await storage.put(entry({ mutationId: "m-2", input: { n: 2 }, createdAt: 999 }));
  const outbox = createMutationOutbox({ storage, flows: [flow], now: () => 61_000, maxAgeMs: 60_000 });
  const result = await outbox.flush();
  assert.equal(result.dropped, 1);
  assert.deepEqual(sent, [1]);
});

test("an entry in its undo window waits even for a forced flush; after it, it is sent", async () => {
  let time = 1_000;
  const sent = [];
  const flow = createFlow({ name: "save", action: async () => sent.push(1) });
  const storage = createMemoryOutboxStorage();
  await storage.put(entry({ notBefore: 5_000, nextAttemptAt: 5_000 }));
  const outbox = createMutationOutbox({ storage, flows: [flow], now: () => time });
  assert.equal((await outbox.flush({ force: true })).waiting, 1);
  assert.deepEqual(sent, []);
  time = 5_000;
  await outbox.flush();
  assert.deepEqual(sent, [1]);
});

test("a run in one tab is not sent by another tab sharing the storage, even on a forced flush, until it fails or its page is gone", async () => {
  let time = 1_000;
  const now = () => time;
  const calls = [];
  let answer;
  const flow = createFlow({
    name: "save",
    action: (input) => (calls.push(input.n), new Promise((resolve, reject) => (answer = { resolve, reject }))),
  });
  const storage = createMemoryOutboxStorage();
  const first = createMutationOutbox({ storage, flows: [flow], now });
  const second = createMutationOutbox({ storage, flows: [flow], now });

  const run = runFlow(flow, { n: 1 }, { outbox: first });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls, [1], "the first tab calls the action");

  time += 5_000;
  assert.equal((await second.flush({ force: true })).waiting, 1, "the other tab leaves it to the first one");
  assert.deepEqual(calls, [1]);

  answer.reject(new TypeError("Failed to fetch"));
  assert.equal((await run).queued, true);
  assert.equal((await storage.list())[0].runningUntil, undefined, "queued: any tab may send it");
  const resend = second.flush({ force: true });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls, [1, 1]);
  answer.resolve({ ok: true });
  assert.equal((await resend).settled, 1);

  // A page closed while it waited for the server: past runningUntil, another tab sends it.
  await storage.put(entry({ mutationId: "gone", input: { n: 2 }, createdAt: time, runningUntil: time + 30_000 }));
  assert.equal((await second.flush({ force: true })).waiting, 1);
  time += 30_001;
  const late = second.flush();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls, [1, 1, 2]);
  answer.resolve({ ok: true });
  assert.equal((await late).settled, 1);
});

test("after a reload, an id created by a queued entry is known as queued, so a run that uses it waits with it", async () => {
  const ids = createIdRegistry();
  const flow = createFlow({
    name: "create",
    tempId: { from: (input) => input.id, to: (result) => result.id },
    action: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  const storage = createMemoryOutboxStorage();
  await storage.put(entry({ flowName: "create", input: { id: "tmp_old" }, tempId: "tmp_old" }));
  const outbox = createMutationOutbox({ storage, flows: [flow], ids, now: () => 1_000, retryDelayMs: () => 0 });
  assert.equal(ids.status("tmp_old"), undefined);
  await outbox.flush();
  assert.equal(ids.status("tmp_old"), "queued");

  const toggle = createFlow({ name: "toggle", action: async () => "sent with a temporary id" });
  const result = await runFlow(toggle, { id: "tmp_old" }, { ids });
  assert.equal(result.status, "error");
  assert.equal(result.error.reason, "queued");
});

test("what a failure without an answer leaves as lastError, whatever was thrown", async () => {
  for (const [thrown, expected] of [
    [new TypeError("Failed to fetch"), "Failed to fetch"],
    ["offline", "offline"],
    [{ code: 1 }, "Unknown error"],
  ]) {
    const flow = createFlow({
      name: "save",
      action: async () => {
        throw thrown;
      },
    });
    const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow] });
    await runFlow(flow, {}, { outbox });
    assert.equal(outbox.getSnapshot()[0].lastError, expected);
  }
});

test("an entry sent again keeps its last error until the next one", async () => {
  let online = false;
  let time = 1_000;
  const flow = createFlow({
    name: "save",
    action: async () => {
      if (!online) throw new TypeError("Failed to fetch");
      return "ok";
    },
  });
  const storage = createMemoryOutboxStorage();
  const outbox = createMutationOutbox({ storage, flows: [flow], now: () => time, retryDelayMs: () => 0 });
  await runFlow(flow, {}, { outbox });
  // The flush sends it again: while it is in flight, the entry still says why it failed.
  let duringFlush;
  const slow = createFlow({
    name: "save",
    action: async () => {
      duringFlush = (await storage.list())[0];
      throw new TypeError("Load failed");
    },
  });
  const second = createMutationOutbox({ storage, flows: [slow], now: () => (time += 1), retryDelayMs: () => 0 });
  await second.flush();
  assert.equal(duringFlush.lastError, "Failed to fetch");
  assert.equal((await storage.list())[0].lastError, "Load failed");
  online = true;
});

test("start(): its triggers flush with force, and stop() ends them and the online listener", async () => {
  const flow = createFlow({ name: "save", action: async () => "ok" });
  const storage = createMemoryOutboxStorage();
  // Waiting for its next attempt: only a forced flush sends it.
  await storage.put(entry({ nextAttemptAt: Number.MAX_SAFE_INTEGER }));
  const outbox = createMutationOutbox({ storage, flows: [flow], now: () => 1_000 });

  const target = new EventTarget();
  const previous = { add: globalThis.addEventListener, remove: globalThis.removeEventListener };
  globalThis.addEventListener = target.addEventListener.bind(target);
  let removed = [];
  globalThis.removeEventListener = (type, listener) => {
    removed.push(type);
    target.removeEventListener(type, listener);
  };
  try {
    let fire;
    let stopped = 0;
    const stop = outbox.start({
      intervalMs: 60_000,
      triggers: [
        (flushNow) => {
          fire = flushNow;
          return () => (stopped += 1);
        },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(outbox.getSnapshot().length, 1, "the first flush is not forced");
    fire();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(outbox.getSnapshot().length, 0, "a trigger forces it");
    stop();
    assert.equal(stopped, 1);
    assert.deepEqual(removed, ["online"]);
  } finally {
    globalThis.addEventListener = previous.add;
    globalThis.removeEventListener = previous.remove;
  }
});

test("the outbox takes the Web Lock of its name, so outboxes of other names do not wait for it", async () => {
  const names = [];
  const locks = {
    request: async (name, options, callback) => {
      names.push(name);
      return callback({ name });
    },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { locks }, configurable: true });
  try {
    const flow = createFlow({ name: "save", action: async () => "ok" });
    await createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow] }).flush();
    await createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow], name: "drafts" }).flush();
  } finally {
    if (previous) Object.defineProperty(globalThis, "navigator", previous);
    else delete globalThis.navigator;
  }
  assert.deepEqual(names, ["mutaflow:outbox:default", "mutaflow:outbox:drafts"]);
});

test("subscribers of the outbox stop hearing it once they unsubscribe", async () => {
  const flow = createFlow({
    name: "save",
    action: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow] });
  let calls = 0;
  const stop = outbox.subscribe((...args) => {
    calls += 1;
    assert.deepEqual(args, []);
  });
  await runFlow(flow, {}, { outbox });
  const heard = calls;
  assert.ok(heard > 0);
  stop();
  await runFlow(flow, {}, { outbox });
  assert.equal(calls, heard);
});

test("localStorage storage: nothing stored, or something that is not a list, is an empty outbox; each entry is kept by its id", () => {
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
  const outbox = createLocalStorageOutboxStorage({ storage, key: "outbox" });
  assert.deepEqual(outbox.list(), []);
  data.set("outbox", "");
  assert.deepEqual(outbox.list(), []);
  data.set("outbox", JSON.stringify({ mutationId: "m" }));
  assert.deepEqual(outbox.list(), []);

  data.delete("outbox");
  outbox.put(entry({ mutationId: "a" }));
  outbox.put(entry({ mutationId: "b" }));
  outbox.put(entry({ mutationId: "a", attempts: 2 }));
  assert.deepEqual(
    outbox.list().map((item) => [item.mutationId, item.attempts]),
    [
      ["b", 0],
      ["a", 2],
    ],
  );
  outbox.delete("a");
  assert.deepEqual(
    outbox.list().map((item) => item.mutationId),
    ["b"],
  );
});
