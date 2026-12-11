// Fewer requests: runs started in quick succession are merged into one call
// (coalesce), and calls of different mutations travel in one request (batch).
import test from "node:test";
import assert from "node:assert/strict";

import { createFlow, createMutationEventStore, createResourceStore, runFlow } from "../packages/mutaflow/dist/index.js";
import { BatchCallError, createActionBatcher, defineMutation } from "../packages/mutaflow/dist/next.js";
import { createBatchAction, createMemoryIdempotencyStore, createMutationAction } from "../packages/mutaflow/dist/next/server.js";
import { createMemoryOutboxStorage, createMutationOutbox } from "../packages/mutaflow/dist/outbox.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function autosaveFlow(action, coalesce = {}) {
  return createFlow({
    name: "saveDraft",
    action,
    coalesce: { merge: (earlier, later) => ({ ...earlier, ...later }), key: (input) => input.id, ...coalesce },
    optimistic: { target: "draft", apply: (draft, input) => ({ ...draft, ...input }) },
  });
}

test("runs started together are sent once, with the merged input, and all end with its result", async () => {
  const calls = [];
  const flow = autosaveFlow(async (input) => {
    calls.push(input);
    return { saved: true, ...input };
  });
  const store = createResourceStore({ draft: { id: "d1", title: "", body: "" } });
  const events = createMutationEventStore();

  const runs = await Promise.all([
    runFlow(flow, { id: "d1", title: "H" }, { store, events }),
    runFlow(flow, { id: "d1", title: "Hello" }, { store, events }),
    runFlow(flow, { id: "d1", body: "World" }, { store, events }),
  ]);

  assert.deepEqual(calls, [{ id: "d1", title: "Hello", body: "World" }]);
  assert.deepEqual(
    runs.map((run) => run.status),
    ["success", "success", "success"],
  );
  assert.ok(runs.every((run) => run.data.title === "Hello"));
  assert.deepEqual(store.get("draft"), { id: "d1", title: "Hello", body: "World" });
  assert.equal(store.pendingLayers("draft"), 0);
  assert.equal(events.getEvents().filter((event) => event.type === "flow:success").length, 3);
});

test("delayMs waits for typing to pause; a later run is sent on its own", async () => {
  const calls = [];
  const flow = autosaveFlow(
    async (input) => {
      calls.push(input.title);
      return input;
    },
    { delayMs: 40 },
  );

  const typing = [
    runFlow(flow, { id: "d1", title: "a" }),
    sleep(10).then(() => runFlow(flow, { id: "d1", title: "ab" })),
    sleep(20).then(() => runFlow(flow, { id: "d1", title: "abc" })),
  ];
  await Promise.all(typing);
  await runFlow(flow, { id: "d1", title: "abcd" });

  assert.deepEqual(calls, ["abc", "abcd"]);
});

test("maxWaitMs sends while runs keep joining", async () => {
  const calls = [];
  const flow = autosaveFlow(
    async (input) => {
      calls.push(input.title);
      return input;
    },
    { delayMs: 30, maxWaitMs: 50 },
  );

  const runs = [];
  for (let i = 1; i <= 8; i += 1) {
    runs.push(runFlow(flow, { id: "d1", title: "x".repeat(i) }));
    await sleep(15);
  }
  await Promise.all(runs);

  assert.ok(calls.length >= 2, `sent ${calls.length} times`);
  assert.equal(calls.at(-1), "xxxxxxxx");
});

test("runs with different keys are not merged", async () => {
  const calls = [];
  const flow = autosaveFlow(async (input) => {
    calls.push(input.id);
    return input;
  });

  await Promise.all([runFlow(flow, { id: "d1", title: "a" }), runFlow(flow, { id: "d2", title: "b" })]);

  assert.deepEqual(calls.sort(), ["d1", "d2"]);
});

test("when the merged call fails, every merged run fails and rolls back", async () => {
  const flow = autosaveFlow(async () => {
    throw new Error("500");
  });
  const store = createResourceStore({ draft: { id: "d1", title: "" } });

  const runs = await Promise.all([runFlow(flow, { id: "d1", title: "a" }, { store }), runFlow(flow, { id: "d1", title: "ab" }, { store })]);

  assert.deepEqual(
    runs.map((run) => [run.status, run.error.message, run.rolledBack]),
    [
      ["error", "500", true],
      ["error", "500", true],
    ],
  );
  assert.deepEqual(store.get("draft"), { id: "d1", title: "" });
});

test("cancelling the run that waits to send cancels the runs merged into it", async () => {
  let called = false;
  const flow = autosaveFlow(
    async () => {
      called = true;
    },
    { delayMs: 50 },
  );
  const controller = new AbortController();

  const first = runFlow(flow, { id: "d1", title: "a" }, { signal: controller.signal });
  const second = runFlow(flow, { id: "d1", title: "ab" });
  await sleep(5);
  controller.abort();

  assert.equal((await first).status, "cancelled");
  assert.equal((await second).status, "cancelled");
  assert.equal(called, false);
});

test("offline, the merged runs are one outbox entry with the merged input", async () => {
  let online = false;
  const calls = [];
  const flow = autosaveFlow(async (input) => {
    if (!online) throw new TypeError("Failed to fetch");
    calls.push(input);
    return input;
  });
  const storage = createMemoryOutboxStorage();
  const outbox = createMutationOutbox({ storage, flows: [flow], retryDelayMs: () => 0 });

  const runs = await Promise.all([runFlow(flow, { id: "d1", title: "a" }, { outbox }), runFlow(flow, { id: "d1", body: "b" }, { outbox })]);

  assert.deepEqual(
    runs.map((run) => run.queued),
    [true, true],
  );
  assert.equal(storage.size(), 1);
  assert.deepEqual((await storage.list())[0].input, { id: "d1", title: "a", body: "b" });

  online = true;
  await outbox.flush();
  assert.deepEqual(calls, [{ id: "d1", title: "a", body: "b" }]);
});

// Batching

test("calls of different flows in the same tick travel in one batch, each with its own mutation id", async () => {
  const batches = [];
  const batcher = createActionBatcher(async (items) => {
    batches.push(items);
    return items.map((item) => ({ ok: true, value: { name: item.name, ...item.input } }));
  });
  const rename = createFlow({ name: "rename", action: batcher.action("renameTodo") });
  const toggle = createFlow({ name: "toggle", action: batcher.action("toggleTodo") });

  const [renamed, toggled] = await Promise.all([
    runFlow(rename, { id: "t1", title: "Milk" }, { mutationId: "m-1" }),
    runFlow(toggle, { id: "t2", done: true }, { mutationId: "m-2" }),
  ]);

  assert.equal(batches.length, 1);
  assert.deepEqual(
    batches[0].map((item) => [item.name, item.context.mutationId]),
    [
      ["renameTodo", "m-1"],
      ["toggleTodo", "m-2"],
    ],
  );
  assert.deepEqual(renamed.data, { name: "renameTodo", id: "t1", title: "Milk" });
  assert.deepEqual(toggled.data, { name: "toggleTodo", id: "t2", done: true });
});

test("createBatchAction runs each call through its own action, with idempotency and failures per call", async () => {
  const renameTodo = defineMutation({ name: "renameTodo" });
  const toggleTodo = defineMutation({ name: "toggleTodo" });
  let renames = 0;
  let toggles = 0;
  const store = createMemoryIdempotencyStore();
  const batch = createBatchAction(
    {
      renameTodo: createMutationAction(
        renameTodo,
        async (input) => {
          renames += 1;
          return { ...input, version: renames };
        },
        {},
        { idempotency: { store } },
      ),
      toggleTodo: createMutationAction(
        toggleTodo,
        async () => {
          toggles += 1;
          throw new Error("db down");
        },
        {},
      ),
    },
    { onError: (error, name) => assert.equal(`${name}: ${error.message}`, "toggleTodo: db down") },
  );
  const batcher = createActionBatcher(batch);
  const renameFlow = renameTodo.client(batcher.action("renameTodo"));
  const toggleFlow = toggleTodo.client(batcher.action("toggleTodo"));

  const [renamed, toggled] = await Promise.all([
    runFlow(renameFlow, { id: "t1", title: "Milk" }, { mutationId: "m-1" }),
    runFlow(toggleFlow, { id: "t1", done: true }, { retries: 1 }),
  ]);
  // The same mutation id again: the stored result, no second write.
  const again = await runFlow(renameFlow, { id: "t1", title: "Milk" }, { mutationId: "m-1" });

  assert.equal(renamed.status, "success");
  assert.deepEqual(again.data, renamed.data);
  assert.equal(renames, 1);
  assert.equal(toggled.status, "error");
  assert.ok(toggled.error instanceof BatchCallError);
  assert.equal(toggled.attempts, 2, "a thrown action is no answer: retried");
  assert.equal(toggles, 2);
});

test("unknown names are answered with a failure, and an oversized batch is refused", async () => {
  const batch = createBatchAction({}, { maxItems: 2 });

  const [unknown] = await batch([{ name: "toString", input: {} }]);
  assert.equal(unknown.value.code, "unknown_action");
  await assert.rejects(batch([{ name: "a" }, { name: "b" }, { name: "c" }]), /at most 2 calls/);
});

test("a batch that does not reach the server fails every call; maxSize sends at once", async () => {
  let sent = 0;
  const batcher = createActionBatcher(
    async (items) => {
      sent += 1;
      if (sent === 1) throw new TypeError("Failed to fetch");
      return items.map((item) => ({ ok: true, value: item.input }));
    },
    { maxSize: 2, delayMs: 10_000 },
  );
  const action = batcher.action("save");

  const results = await Promise.allSettled([action(1), action(2)]);
  assert.deepEqual(
    results.map((result) => result.status),
    ["rejected", "rejected"],
  );

  const later = action(3);
  await batcher.flush();
  assert.equal(await later, 3);
  assert.equal(sent, 2);
});
