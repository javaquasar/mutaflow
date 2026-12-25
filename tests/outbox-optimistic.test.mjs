// Queued runs keep their optimistic update on screen until the outbox sends
// them, across a reload too, and lose it only when they will never be sent.
import test from "node:test";
import assert from "node:assert/strict";

import "./helpers/web-locks.mjs";
import { actionFailure, createFlow, createResourceStore, runFlow } from "../packages/mutaflow/dist/index.js";
import { createMemoryOutboxStorage, createMutationOutbox } from "../packages/mutaflow/dist/outbox.js";

const offline = () => new TypeError("Failed to fetch");

/** A server of todos that fails like a lost connection while `online` is false. */
function createServer() {
  const server = {
    online: true,
    answer: undefined,
    calls: 0,
    action: async (input) => {
      server.calls += 1;
      if (!server.online) throw offline();
      if (server.answer) return server.answer;
      return { id: input.id, done: input.done };
    },
  };
  return server;
}

function toggleFlow(server) {
  return createFlow({
    name: "toggleTodo",
    action: server.action,
    optimistic: {
      target: "todos",
      apply: (todos, input) => todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)),
    },
  });
}

const todos = () => [
  { id: "1", done: false },
  { id: "2", done: false },
];
const done = (store) => store.get("todos").map((todo) => todo.done);

test("a queued run keeps its optimistic update until it is sent, then the update is confirmed", async () => {
  const server = createServer();
  const flow = toggleFlow(server);
  const store = createResourceStore({ todos: todos() });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow], store, retryDelayMs: () => 0 });

  server.online = false;
  const run = await runFlow(flow, { id: "1", done: true }, { store, outbox });

  assert.equal(run.queued, true);
  assert.equal(run.rolledBack, false);
  assert.deepEqual(done(store), [true, false], "still shown as done");
  assert.equal(store.pendingLayers("todos"), 1);
  assert.deepEqual(
    store.getConfirmed("todos").map((todo) => todo.done),
    [false, false],
  );

  // A refetch while it waits keeps it on top.
  store.set("todos", todos());
  assert.deepEqual(done(store), [true, false]);

  server.online = true;
  const flushed = await outbox.flush({ force: true });

  assert.equal(flushed.settled, 1);
  assert.equal(store.pendingLayers("todos"), 0);
  assert.deepEqual(
    store.getConfirmed("todos").map((todo) => todo.done),
    [true, false],
  );
});

test("a run sent again keeps its place among the other updates", async () => {
  const server = createServer();
  const flow = toggleFlow(server);
  const store = createResourceStore({ todos: todos() });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow], store, retryDelayMs: () => 0 });

  server.online = false;
  await runFlow(flow, { id: "1", done: true }, { store, outbox });
  await runFlow(flow, { id: "2", done: true }, { store, outbox });
  assert.equal(store.pendingLayers("todos"), 2);

  // Still offline: sent again, queued again, both still shown.
  const again = await outbox.flush({ force: true });
  assert.equal(again.deferred, 2);
  assert.equal(store.pendingLayers("todos"), 2, "replaced in place, not added twice");
  assert.deepEqual(done(store), [true, true]);
});

test("an answer such as a conflict removes the kept update", async () => {
  const server = createServer();
  const flow = toggleFlow(server);
  const store = createResourceStore({ todos: todos() });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow], store, retryDelayMs: () => 0 });

  server.online = false;
  await runFlow(flow, { id: "1", done: true }, { store, outbox });

  server.online = true;
  server.answer = actionFailure({ code: "conflict" });
  await outbox.flush({ force: true });

  assert.equal(store.pendingLayers("todos"), 0);
  assert.deepEqual(done(store), [false, false], "rolled back: the server refused it");
  assert.deepEqual(outbox.getSnapshot(), []);
});

test("after a reload the outbox shows the queued updates again, and sends them", async () => {
  const server = createServer();
  const storage = createMemoryOutboxStorage();
  const before = createResourceStore({ todos: todos() });
  const first = createMutationOutbox({ storage, flows: [toggleFlow(server)], store: before });

  server.online = false;
  await runFlow(toggleFlow(server), { id: "2", done: true }, { store: before, outbox: first });

  // A new page: a fresh store from the server, and a new outbox on the same storage.
  const store = createResourceStore({ todos: todos() });
  const outbox = createMutationOutbox({ storage, flows: [toggleFlow(server)], store, retryDelayMs: () => 0 });
  await outbox.refresh();

  assert.deepEqual(done(store), [false, true], "the change made before the reload is shown");
  assert.equal(store.pendingLayers("todos"), 1);

  server.online = true;
  await outbox.flush({ force: true });

  assert.equal(store.pendingLayers("todos"), 0);
  assert.deepEqual(
    store.getConfirmed("todos").map((todo) => todo.done),
    [false, true],
  );
});

test("discarding an entry, or dropping it as too old, removes its update", async () => {
  const server = createServer();
  const flow = toggleFlow(server);
  const store = createResourceStore({ todos: todos() });
  let time = 1_000_000;
  const dropped = [];
  const outbox = createMutationOutbox({
    storage: createMemoryOutboxStorage(),
    flows: [flow],
    store,
    now: () => time,
    maxAgeMs: 1000,
    onDrop: (entry) => dropped.push(entry.flowName),
  });

  server.online = false;
  await runFlow(flow, { id: "1", done: true }, { store, outbox });
  await runFlow(flow, { id: "2", done: true }, { store, outbox });
  const [first] = outbox.getSnapshot();

  await outbox.discard(first.mutationId);
  assert.deepEqual(done(store), [false, true]);

  time += 5000;
  await outbox.flush({ force: true });
  assert.deepEqual(dropped, ["toggleTodo"]);
  assert.deepEqual(done(store), [false, false]);
  assert.equal(store.pendingLayers("todos"), 0);
});

test("an entry sent by another tab loses its update here", async () => {
  const server = createServer();
  const flow = toggleFlow(server);
  const storage = createMemoryOutboxStorage();
  const store = createResourceStore({ todos: todos() });
  const outbox = createMutationOutbox({ storage, flows: [flow], store });

  server.online = false;
  await runFlow(flow, { id: "1", done: true }, { store, outbox });
  const [entry] = outbox.getSnapshot();

  await storage.delete(entry.mutationId); // what the other tab does after sending it
  await outbox.refresh();

  assert.equal(store.pendingLayers("todos"), 0);
});

test("keepOptimistic: false, or a run with another store, rolls back as before", async () => {
  const server = createServer();
  const flow = toggleFlow(server);
  const store = createResourceStore({ todos: todos() });
  const rollingBack = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow], store, keepOptimistic: false });

  server.online = false;
  const run = await runFlow(flow, { id: "1", done: true }, { store, outbox: rollingBack });
  assert.equal(run.queued, true);
  assert.equal(run.rolledBack, true);
  assert.deepEqual(done(store), [false, false]);

  const other = createResourceStore({ todos: todos() });
  const keeping = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow], store });
  const elsewhere = await runFlow(flow, { id: "1", done: true }, { store: other, outbox: keeping });
  assert.equal(elsewhere.rolledBack, true, "the outbox could not remove it from a store it does not know");
  assert.equal(other.pendingLayers("todos"), 0);
});

test("a store layer of a run is replaced in place, keeping the order of the runs", () => {
  const store = createResourceStore({ list: [] });
  store.addLayer("list", "a", (list) => [...list, "a"]);
  store.addLayer("list", "b", (list) => [...list, "b"]);
  store.addLayer("list", "a", (list) => [...list, "A"]);

  assert.deepEqual(store.get("list"), ["A", "b"]);
  assert.equal(store.pendingLayers("list"), 2);
  assert.throws(
    () =>
      store.addLayer("list", "b", () => {
        throw new Error("no");
      }),
    /no/,
  );
  assert.deepEqual(store.get("list"), ["A", "b"], "a failing replacement changes nothing");
});

test("coalesced runs that are queued keep the merged change on screen, as the outbox will send it", async () => {
  const store = createResourceStore({ draft: { title: "", body: "" } });
  const storage = createMemoryOutboxStorage();
  const saveDraft = createFlow({
    name: "saveDraft",
    action: async () => {
      throw offline();
    },
    coalesce: { key: () => "draft", merge: (earlier, later) => ({ ...earlier, ...later }), delayMs: 10 },
    optimistic: { target: "draft", apply: (draft, change) => ({ ...draft, ...change }) },
  });
  const outbox = createMutationOutbox({ storage, flows: [saveDraft], store });

  const runs = await Promise.all(
    [{ title: "Hi" }, { body: "Hello" }, { body: "Hello world" }].map((change) => runFlow(saveDraft, change, { store, outbox })),
  );

  assert.ok(runs.every((run) => run.queued));
  const [entry] = await storage.list();
  assert.deepEqual(entry.input, { title: "Hi", body: "Hello world" });
  assert.deepEqual(store.get("draft"), { title: "Hi", body: "Hello world" });
  assert.equal(store.pendingLayers("draft"), 1, "one layer, for the one entry");
});
