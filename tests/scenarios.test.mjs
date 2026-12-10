// Scenarios at the edges of the core: what happens when a user clicks twice,
// cancels before a run starts, a fault runs out, a storage throws, an id is
// awaited after its create was queued, or a value does not fit JSON.
import test from "node:test";
import assert from "node:assert/strict";

import {
  createFaultInjector,
  createFlow,
  createIdRegistry,
  createMutationEventStore,
  createResourceStore,
  createTempId,
  DependencyError,
  getMutationState,
  isDependencyError,
  isMutationSkippedError,
  reviveMutationError,
  runFlow,
  serializeMutationEvent,
} from "../packages/mutaflow/dist/index.js";
import { createLocalStorageOutboxStorage, createMemoryOutboxStorage, createMutationOutbox } from "../packages/mutaflow/dist/outbox.js";

const offline = () => new TypeError("Failed to fetch");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

// --- Runs --------------------------------------------------------------------

test("a fixed redirect is returned with the result, and a function's undefined is no redirect", async () => {
  const fixed = createFlow({ name: "save", action: async () => ({ id: "1" }), redirect: "/todos" });
  assert.equal((await runFlow(fixed, {})).redirectTo, "/todos");

  const sometimes = createFlow({
    name: "save",
    action: async (input) => ({ id: input.id }),
    redirect: ({ result }) => (result.id === "2" ? "/two" : undefined),
  });
  assert.equal((await runFlow(sometimes, { id: "2" })).redirectTo, "/two");
  assert.equal((await runFlow(sometimes, { id: "1" })).redirectTo, undefined);
});

test("a middleware that calls next() twice fails the run, and the action runs once", async () => {
  let calls = 0;
  const flow = createFlow({
    name: "save",
    action: async () => {
      calls += 1;
      return "ok";
    },
    middleware: [
      async (_context, next) => {
        await next();
        return next();
      },
    ],
  });

  const run = await runFlow(flow, {});
  assert.equal(run.status, "error");
  assert.match(run.error.message, /next\(\) multiple times/);
  assert.equal(calls, 1);
});

test("mutation ids are made with getRandomValues where randomUUID is missing", async (t) => {
  const original = crypto.randomUUID;
  Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true, writable: true });
  t.after(() => Object.defineProperty(crypto, "randomUUID", { value: original, configurable: true, writable: true }));

  const ids = [];
  const flow = createFlow({ name: "save", action: async (_input, context) => ids.push(context.mutationId) });
  await runFlow(flow, {});
  await runFlow(flow, {});
  assert.match(ids[0], /^[0-9a-f]{32}$/);
  assert.notEqual(ids[0], ids[1]);
});

test("an undo window cancelled before the run starts never calls the action", async () => {
  let calls = 0;
  const flow = createFlow({ name: "remove", undo: { delayMs: 1000 }, action: async () => (calls += 1) });
  const controller = new AbortController();
  controller.abort();

  const run = await runFlow(flow, {}, { signal: controller.signal });
  assert.equal(run.status, "cancelled");
  assert.equal(calls, 0);
});

test("a run the journal cannot record fails without calling the action; a journal failing later is only reported", async () => {
  let calls = 0;
  const flow = createFlow({
    name: "save",
    action: async () => {
      calls += 1;
      return "ok";
    },
    optimistic: { target: "count", apply: (count) => count + 1 },
  });
  const store = createResourceStore({ count: 0 });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow] });

  // Not recorded: it would not survive a reload, so it does not go on.
  const full = {
    ...outbox,
    begin: () => {
      throw new Error("storage is full");
    },
  };
  const failed = await runFlow(flow, {}, { outbox: full, store });
  assert.equal(failed.status, "error");
  assert.equal(failed.error.message, "storage is full");
  assert.equal(calls, 0);
  assert.equal(store.get("count"), 0, "the optimistic change is taken back");

  // Recorded, but the journal fails to finish: the run is saved, and the failure reported.
  const flaky = {
    ...outbox,
    finish: () => {
      throw new Error("could not delete the entry");
    },
  };
  const saved = await runFlow(flow, {}, { outbox: flaky, store });
  assert.equal(saved.status, "success");
  assert.deepEqual(
    saved.hookErrors.map((error) => error.message),
    ["could not delete the entry"],
  );
  assert.equal(calls, 1);
});

// --- Concurrency -------------------------------------------------------------

test("drop: a second click while the first is in flight is skipped as busy, and the first is saved", async () => {
  const gate = deferred();
  const calls = [];
  const flow = createFlow({
    name: "pay",
    concurrency: { mode: "drop", key: (input) => input.orderId },
    action: async (input) => {
      calls.push(input);
      await gate.promise;
      return "paid";
    },
  });

  const first = runFlow(flow, { orderId: "o1" });
  const second = await runFlow(flow, { orderId: "o1" });
  assert.equal(second.status, "cancelled");
  assert.equal(isMutationSkippedError(second.error), true);
  assert.equal(second.error.reason, "busy");

  // Another key is not busy.
  const other = runFlow(flow, { orderId: "o2" });
  gate.resolve();
  assert.equal((await first).status, "success");
  assert.equal((await other).status, "success");
  assert.deepEqual(
    calls.map((input) => input.orderId),
    ["o1", "o2"],
  );
});

test("queue: a run cancelled while it waits for its turn is not sent", async () => {
  const gate = deferred();
  const calls = [];
  const flow = createFlow({
    name: "save",
    concurrency: { mode: "queue", key: () => "one" },
    action: async (input) => {
      calls.push(input.n);
      if (input.n === 1) await gate.promise;
      return input.n;
    },
  });

  const first = runFlow(flow, { n: 1 });
  const controller = new AbortController();
  const second = runFlow(flow, { n: 2 }, { signal: controller.signal });
  controller.abort();
  const third = runFlow(flow, { n: 3 });
  gate.resolve();

  assert.equal((await first).status, "success");
  assert.equal((await second).status, "cancelled");
  assert.equal((await third).status, "success");
  assert.deepEqual(calls, [1, 3]);
});

test("queue: a signal already aborted cancels the run before it takes a turn", async () => {
  const flow = createFlow({ name: "save", concurrency: { mode: "queue", key: () => "one" }, action: async () => "ok" });
  const controller = new AbortController();
  controller.abort();
  assert.equal((await runFlow(flow, {}, { signal: controller.signal })).status, "cancelled");
  // The turn was not taken: the next run goes at once.
  assert.equal((await runFlow(flow, {})).status, "success");
});

for (const mode of ["queue", "latest"]) {
  test(
    `${mode}: a run cancelled after it got in line leaves the line, and the runs after it still get their turn`,
    { timeout: 5_000 },
    async () => {
      const gate = deferred();
      const calls = [];
      const flow = createFlow({
        name: "save",
        concurrency: { mode, key: () => "one" },
        action: async (input) => {
          calls.push(input.n);
          if (input.n === 1) await gate.promise;
          return input.n;
        },
      });

      const first = runFlow(flow, { n: 1 });
      const controller = new AbortController();
      const second = runFlow(flow, { n: 2 }, { signal: controller.signal });
      // Let it reach the line before it is cancelled.
      await new Promise((resolve) => setTimeout(resolve, 5));
      controller.abort();
      const cancelled = await second;
      assert.equal(cancelled.status, "cancelled", "ends at once, not when its turn comes");
      assert.equal(cancelled.error.name, "AbortError");
      assert.equal(cancelled.error.message, "Mutation cancelled");

      const third = runFlow(flow, { n: 3 });
      gate.resolve();
      assert.equal((await first).status, "success");
      assert.equal((await third).status, "success");
      // And the line is free afterwards.
      assert.equal((await runFlow(flow, { n: 4 })).status, "success");
      assert.deepEqual(calls, [1, 3, 4]);
    },
  );
}

test('the mode alone (concurrency: "queue") puts every run of the flow in one line', async () => {
  const gate = deferred();
  let inFlight = 0;
  let most = 0;
  const flow = createFlow({
    name: "save",
    concurrency: "queue",
    action: async (input) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      if (input.n === 1) await gate.promise;
      inFlight -= 1;
      return input.n;
    },
  });
  const runs = [runFlow(flow, { n: 1 }), runFlow(flow, { n: 2 }), runFlow(flow, { n: 3 })];
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(most, 1);
  gate.resolve();
  assert.deepEqual(
    (await Promise.all(runs)).map((result) => result.data),
    [1, 2, 3],
  );
  assert.equal(most, 1);

  const drop = createFlow({ name: "pay", concurrency: "drop", action: () => gate.promise });
  const paying = runFlow(drop, { orderId: "a" });
  const skipped = await runFlow(drop, { orderId: "b" });
  assert.equal(skipped.error.reason, "busy", "without a key, every run has the same one");
  assert.equal(skipped.error.message, "Mutation skipped: a run with the same key is in flight");
  await paying;
});

test("the skipped errors say why", async () => {
  const gate = deferred();
  const flow = createFlow({ name: "search", concurrency: "latest", action: () => gate.promise });
  const first = runFlow(flow, {});
  const superseded = runFlow(flow, {});
  const newest = runFlow(flow, {});
  const result = await superseded;
  assert.equal(result.error.reason, "superseded");
  assert.match(result.error.message, /newer run/);
  assert.notEqual(result.error.message, "Mutation skipped: a run with the same key is in flight");
  gate.resolve();
  await Promise.all([first, newest]);
});

// --- Faults ------------------------------------------------------------------

test("a fault with times is used up, one attempt at a time, and a fault for one flow wins over *", async () => {
  const faults = createFaultInjector();
  faults.set("*", { serverError: 503, times: 2 });
  assert.deepEqual(faults.get("save"), { serverError: 503, times: 2 });
  faults.set("save", { latencyMs: 1 });
  assert.deepEqual(faults.get("save"), { latencyMs: 1 }, "the fault of the flow comes first");
  faults.remove("save");

  let calls = 0;
  const flow = createFlow({ name: "save", action: async () => (calls += 1) });
  const first = await runFlow(flow, {}, { faults });
  assert.equal(first.status, "error");
  assert.equal(faults.get("save").times, 1, "one use left");
  const second = await runFlow(flow, {}, { faults });
  assert.equal(second.status, "error");
  assert.equal(faults.get("save"), undefined, "used up");
  assert.equal((await runFlow(flow, {}, { faults })).status, "success");
  assert.equal(calls, 1, "the action ran only once the faults were gone");
});

test("latency of a fault cancelled before it starts does not call the action", async () => {
  const faults = createFaultInjector();
  faults.set("save", { latencyMs: 10_000 });
  let calls = 0;
  const flow = createFlow({ name: "save", action: async () => (calls += 1) });
  const controller = new AbortController();
  controller.abort();
  const run = await runFlow(flow, {}, { faults, signal: controller.signal });
  assert.equal(run.status, "cancelled");
  assert.equal(calls, 0);
});

// --- Mutation state ----------------------------------------------------------

test("a queued run sent again by the outbox is pending again in the mutation state, then saved", async () => {
  let online = false;
  const flow = createFlow({
    name: "save",
    action: async (input) => {
      if (!online) throw offline();
      return { saved: input.title };
    },
  });
  const events = createMutationEventStore();
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow], events, retryDelayMs: () => 0 });

  await runFlow(flow, { title: "Draft" }, { outbox, events });
  let state = getMutationState(events.getEvents(), flow);
  assert.equal(state.latest.status, "error");
  assert.equal(state.latest.queued, true);

  online = true;
  await outbox.flush();

  state = getMutationState(events.getEvents(), flow);
  assert.equal(state.latest.status, "success");
  assert.deepEqual(state.latest.result, { saved: "Draft" });
  assert.equal(state.latest.queued, undefined);
  assert.equal(state.latest.error, undefined);
  assert.equal(state.pending, false);
  assert.equal(state.pendingRuns.length, 0);
});

// --- Temporary ids -----------------------------------------------------------

test("an id whose create was queued offline makes the runs that wait for it fail with DependencyError queued", async () => {
  const ids = createIdRegistry();
  const tempId = createTempId();
  const create = createFlow({
    name: "create",
    tempId: { from: (input) => input.tempId, to: (result) => result.id },
    action: async () => {
      throw offline();
    },
  });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [create], ids });
  const toggle = createFlow({ name: "toggle", action: async (input) => input.id });

  const created = runFlow(create, { tempId }, { ids, outbox });
  const toggled = runFlow(toggle, { id: tempId }, { ids });
  assert.equal((await created).queued, true);
  const run = await toggled;
  assert.equal(run.status, "error");
  assert.equal(isDependencyError(run.error), true);
  assert.equal(run.error.reason, "queued");
});

test("a run that waits for an id with a signal already aborted is cancelled at once", async () => {
  const ids = createIdRegistry();
  const tempId = createTempId();
  const gate = deferred();
  const create = createFlow({
    name: "create",
    tempId: { from: (input) => input.tempId, to: (result) => result.id },
    action: () => gate.promise,
  });
  const toggle = createFlow({ name: "toggle", action: async (input) => input.id });
  const created = runFlow(create, { tempId }, { ids });

  const controller = new AbortController();
  controller.abort();
  const run = await runFlow(toggle, { id: tempId }, { ids, signal: controller.signal });
  assert.equal(run.status, "cancelled");

  gate.resolve({ id: "real-1" });
  await created;
  assert.equal(ids.resolve(tempId), "real-1");
});

test("isDependencyError knows an error that came through structured clone or JSON", () => {
  const original = new DependencyError("failed", "temp_1");
  assert.equal(isDependencyError(original), true);
  const copied = Object.assign(new Error(original.message), { name: "DependencyError", tempId: "temp_1" });
  assert.equal(isDependencyError(copied), true);
  assert.equal(isDependencyError(Object.assign(new Error("x"), { name: "DependencyError" })), false, "no tempId");
  assert.equal(isDependencyError({ name: "DependencyError", tempId: "temp_1" }), false, "not an Error");
});

// --- Serialization -----------------------------------------------------------

test("events with Maps, Sets and plain values serialize to JSON, and revive leaves non-errors alone", () => {
  const event = {
    type: "flow:start",
    flowName: "tag",
    flowId: "f1",
    attempt: 1,
    stage: "optimistic",
    timestamp: 1,
    input: {
      tags: new Set(["a", "b"]),
      counts: new Map([
        ["a", 1],
        [2, new Set([3])],
      ]),
    },
  };
  const serialized = serializeMutationEvent(event, { includeInput: true });
  assert.deepEqual(serialized.input, { tags: ["a", "b"], counts: { a: 1, 2: [3] } });
  assert.doesNotThrow(() => JSON.stringify(serialized));

  assert.equal(reviveMutationError(undefined), undefined);
  assert.equal(reviveMutationError("text"), "text");
  assert.equal(reviveMutationError(42), 42);
});

// --- Store -------------------------------------------------------------------

test("a layer that no longer applies when it is committed keeps the confirmed value", () => {
  const store = createResourceStore({ todos: [{ id: "1", done: false }] });
  store.addLayer("todos", "run-1", (todos) => {
    if (!todos.some((todo) => todo.id === "1")) throw new Error("gone");
    return todos.map((todo) => ({ ...todo, done: true }));
  });
  // Fresh data without the todo: the layer is skipped in the view.
  store.set("todos", [{ id: "2", done: false }]);
  assert.deepEqual(store.get("todos"), [{ id: "2", done: false }]);

  assert.equal(store.commitLayer("todos", "run-1"), true);
  assert.deepEqual(store.getConfirmed("todos"), [{ id: "2", done: false }]);
  assert.equal(store.pendingLayers("todos"), 0);
});

// --- Outbox storage ----------------------------------------------------------

test("the localStorage outbox needs a localStorage, and says so", (t) => {
  const original = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", { value: undefined, configurable: true, writable: true });
  t.after(() => Object.defineProperty(globalThis, "localStorage", { value: original, configurable: true, writable: true }));
  // Created where there is none (on the server), it says so when used.
  const storage = createLocalStorageOutboxStorage();
  assert.throws(() => storage.list(), /localStorage is not available/);
});

test("an outbox entry keeps the message of an error that is not an Error", async () => {
  const flow = createFlow({
    name: "save",
    action: async () => {
      throw Object.assign(offline(), { message: "Failed to fetch" });
    },
  });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow] });
  await runFlow(flow, {}, { outbox });
  assert.equal(outbox.getSnapshot()[0].lastError, "Failed to fetch");
});

test("going back online flushes the outbox, and a failing flush is reported, not thrown", async (t) => {
  const target = new EventTarget();
  const originalAdd = globalThis.addEventListener;
  const originalRemove = globalThis.removeEventListener;
  globalThis.addEventListener = target.addEventListener.bind(target);
  globalThis.removeEventListener = target.removeEventListener.bind(target);
  t.after(() => {
    globalThis.addEventListener = originalAdd;
    globalThis.removeEventListener = originalRemove;
  });

  const storage = createMemoryOutboxStorage();
  const flow = createFlow({ name: "save", action: async () => "ok" });
  const outbox = createMutationOutbox({ storage, flows: [flow] });
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  t.after(() => {
    console.error = originalError;
  });

  const stop = outbox.start({ intervalMs: 60_000 });
  // A storage that fails to list: the flush fails, and is reported.
  storage.list = () => {
    throw new Error("disk error");
  };
  target.dispatchEvent(new Event("online"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  stop();
  assert.equal(
    errors.some((line) => line.includes("outbox flush failed")),
    true,
  );
});

// --- Listeners ---------------------------------------------------------------

test("a subscriber that throws does not fail the run, and the other subscribers still hear every change", async (t) => {
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args.join(" "));
  t.after(() => {
    console.error = original;
  });

  const events = createMutationEventStore();
  const store = createResourceStore({ count: 0 });
  const faults = createFaultInjector();
  const heard = { events: 0, store: 0, faults: 0 };
  events.subscribe(() => {
    throw new Error("a broken component");
  });
  events.subscribe(() => (heard.events += 1));
  store.subscribe("count", () => {
    throw new Error("a broken component");
  });
  store.subscribe("count", () => (heard.store += 1));
  faults.subscribe(() => {
    throw new Error("a broken panel");
  });
  faults.subscribe(() => (heard.faults += 1));

  const flow = createFlow({ name: "add", action: async () => 1, optimistic: { target: "count", apply: (count) => count + 1 } });
  const run = await runFlow(flow, {}, { events, store });
  assert.equal(run.status, "success");
  assert.equal(store.get("count"), 1);
  assert.ok(heard.events >= 2, "start and success");
  assert.ok(heard.store >= 1);

  faults.set("add", { latencyMs: 1 });
  assert.equal(heard.faults, 1);
  assert.equal(
    logged.some((line) => line.includes("[mutaflow] event store listener failed")),
    true,
  );
  assert.equal(
    logged.some((line) => line.includes("[mutaflow] resource store listener failed")),
    true,
  );
});
