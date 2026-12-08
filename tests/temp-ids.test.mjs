// Temporary ids: work with an item created optimistically before the server
// answers. Runs that use its temporary id wait for the real id.
import test from "node:test";
import assert from "node:assert/strict";

import {
  createFlow,
  createIdRegistry,
  createMutationEventStore,
  createResourceStore,
  createTempId,
  DependencyError,
  isDependencyError,
  resolveTempId,
  runFlow,
} from "../packages/mutaflow/dist/index.js";
import { createMemoryOutboxStorage, createMutationOutbox } from "../packages/mutaflow/dist/outbox.js";

/** An action the test answers by hand. */
function createServer() {
  const calls = [];
  const action = (input, context) => new Promise((resolve, reject) => calls.push({ input, context, resolve, reject }));
  return { calls, action };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function until(condition) {
  for (let i = 0; i < 200 && !condition(); i += 1) await tick();
  assert.ok(condition(), "timed out");
}

function todoFlows(createAction, toggleAction) {
  const createTodo = createFlow({
    name: "createTodo",
    action: createAction,
    tempId: { from: (input) => input.id, to: (result) => result.id },
    optimistic: { target: "todos", apply: (todos = [], input) => [...todos, { id: input.id, title: input.title, done: false }] },
  });
  const toggleTodo = createFlow({
    name: "toggleTodo",
    action: toggleAction,
    optimistic: { target: "todos", apply: (todos = [], input) => todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)) },
  });
  return { createTodo, toggleTodo };
}

test("createTempId makes distinct ids, and an unknown id resolves to itself", () => {
  const a = createTempId();
  const b = createTempId("todo");

  assert.match(a, /^tmp_[a-z0-9]+$/);
  assert.match(b, /^todo_[a-z0-9]+$/);
  assert.notEqual(a, createTempId());
  assert.equal(resolveTempId("42"), "42");
});

test("a toggle of a todo that is still being created waits, and is sent with the real id", async () => {
  const ids = createIdRegistry();
  const server = createServer();
  const toggled = [];
  const { createTodo, toggleTodo } = todoFlows(server.action, async (input) => { toggled.push(input); return input; });
  const store = createResourceStore({ todos: [] });
  const events = createMutationEventStore();
  const id = ids.create();

  const creating = runFlow(createTodo, { id, title: "Milk" }, { ids, store, events });
  const toggling = runFlow(toggleTodo, { id, done: true }, { ids, store, events });

  // Both changes are on screen at once; the toggle has not reached the server.
  await until(() => server.calls.length === 1);
  assert.deepEqual(store.get("todos"), [{ id, title: "Milk", done: true }]);
  assert.equal(toggled.length, 0);
  assert.equal(ids.status(id), "pending");

  server.calls[0].resolve({ id: "42", title: "Milk" });
  const [created, toggle] = await Promise.all([creating, toggling]);

  assert.equal(created.status, "success");
  assert.equal(toggle.status, "success");
  assert.deepEqual(toggled, [{ id: "42", done: true }]);
  assert.equal(ids.resolve(id), "42");
  assert.equal(ids.status(id), "resolved");
  const success = events.getEvents().find((event) => event.flowName === "toggleTodo" && event.type === "flow:success");
  assert.deepEqual(success.input, { id: "42", done: true });
});

test("temporary ids are found in nested objects and arrays, and other values are left alone", async () => {
  const ids = createIdRegistry();
  const a = ids.create();
  const b = ids.create();
  ids.begin(a);
  ids.begin(b);
  ids.settle(a, "1");
  ids.settle(b, "2");
  const date = new Date(0);

  const input = { move: { ids: [a, b, "3"] }, note: `${a} stays inside a longer string`, at: date };
  const rewritten = await ids.rewrite(input);

  assert.deepEqual(rewritten.move.ids, ["1", "2", "3"]);
  assert.equal(rewritten.note, `${a} stays inside a longer string`);
  assert.equal(rewritten.at, date);
  const plain = { id: "x" };
  assert.equal(await ids.rewrite(plain), plain, "no copy without temporary ids");
  assert.equal(ids.rewriteKnown(plain), plain);
});

test("when the create fails, the toggle fails with DependencyError and its change is rolled back", async () => {
  const ids = createIdRegistry();
  const server = createServer();
  let toggleCalls = 0;
  const { createTodo, toggleTodo } = todoFlows(server.action, async () => { toggleCalls += 1; });
  const store = createResourceStore({ todos: [] });
  const id = ids.create();

  const creating = runFlow(createTodo, { id, title: "Milk" }, { ids, store });
  const toggling = runFlow(toggleTodo, { id, done: true }, { ids, store });
  await until(() => server.calls.length === 1);
  server.calls[0].reject(new Error("500"));
  const [created, toggle] = await Promise.all([creating, toggling]);

  assert.equal(created.status, "error");
  assert.equal(toggle.status, "error");
  assert.ok(isDependencyError(toggle.error));
  assert.equal(toggle.error.reason, "failed");
  assert.equal(toggle.error.tempId, id);
  assert.equal(toggle.error.cause.message, "500");
  assert.equal(toggle.rolledBack, true);
  assert.equal(toggleCalls, 0);

  // A later run that uses the id fails at once.
  const later = await runFlow(toggleTodo, { id, done: false }, { ids, store });
  assert.ok(later.error instanceof DependencyError);
});

test("an undone create fails the runs that use its id", async () => {
  const ids = createIdRegistry();
  const controller = new AbortController();
  const createTodo = createFlow({ name: "createTodo", action: async (input) => input, tempId: { from: (input) => input.id, to: (result) => result.id }, undo: { delayMs: 10_000 } });
  const renameTodo = createFlow({ name: "renameTodo", action: async (input) => input });
  const id = ids.create();

  const creating = runFlow(createTodo, { id }, { ids, signal: controller.signal });
  const renaming = runFlow(renameTodo, { id, title: "x" }, { ids });
  await tick();
  controller.abort();

  assert.equal((await creating).status, "cancelled");
  assert.equal((await renaming).error.reason, "failed");
});

test("a run waiting for an id can be cancelled", async () => {
  const ids = createIdRegistry();
  const server = createServer();
  const { createTodo, toggleTodo } = todoFlows(server.action, async () => {});
  const controller = new AbortController();
  const id = ids.create();

  const creating = runFlow(createTodo, { id, title: "x" }, { ids });
  const toggling = runFlow(toggleTodo, { id, done: true }, { ids, signal: controller.signal });
  await until(() => server.calls.length === 1);
  controller.abort();

  assert.equal((await toggling).status, "cancelled");
  server.calls[0].resolve({ id: "7" });
  assert.equal((await creating).status, "success");
});

test("offline: both runs are queued, and the outbox sends the create first and the toggle with the real id", async () => {
  const ids = createIdRegistry();
  let online = false;
  const sent = [];
  const createAction = async (input) => {
    if (!online) throw new TypeError("Failed to fetch");
    sent.push(["create", input]);
    return { id: "42" };
  };
  const toggleAction = async (input) => {
    if (!online) throw new TypeError("Failed to fetch");
    sent.push(["toggle", input]);
    return input;
  };
  const { createTodo, toggleTodo } = todoFlows(createAction, toggleAction);
  const storage = createMemoryOutboxStorage();
  const outbox = createMutationOutbox({ storage, flows: [createTodo, toggleTodo], ids, retryDelayMs: () => 0 });
  const id = ids.create();

  const created = await runFlow(createTodo, { id, title: "Milk" }, { ids, outbox });
  const toggled = await runFlow(toggleTodo, { id, done: true }, { ids, outbox });

  assert.equal(created.queued, true);
  assert.equal(toggled.queued, true);
  assert.equal(toggled.error.reason, "queued");
  assert.deepEqual(outbox.getSnapshot().map((entry) => [entry.flowName, entry.tempId]), [["createTodo", id], ["toggleTodo", undefined]]);

  online = true;
  const flushed = await outbox.flush();

  assert.equal(flushed.settled, 2);
  assert.deepEqual(sent, [["create", { id, title: "Milk" }], ["toggle", { id: "42", done: true }]]);
  assert.equal(storage.size(), 0);
});

test("after a reload, the outbox still sends the create before the runs that use its id", async () => {
  const storage = createMemoryOutboxStorage();
  const offline = async () => { throw new TypeError("Failed to fetch"); };
  const before = todoFlows(offline, offline);
  const pageIds = createIdRegistry();
  const pageOutbox = createMutationOutbox({ storage, flows: [before.createTodo, before.toggleTodo], ids: pageIds });
  const id = pageIds.create();
  await runFlow(before.createTodo, { id, title: "Milk" }, { ids: pageIds, outbox: pageOutbox });
  await runFlow(before.toggleTodo, { id, done: true }, { ids: pageIds, outbox: pageOutbox });

  // A new page: a new registry that knows nothing of the id.
  const sent = [];
  const server = createServer();
  const after = todoFlows(server.action, async (input) => { sent.push(input); return input; });
  const ids = createIdRegistry();
  const outbox = createMutationOutbox({ storage, flows: [after.createTodo, after.toggleTodo], ids, retryDelayMs: () => 0 });

  const flushing = outbox.flush({ force: true });
  await until(() => server.calls.length === 1);
  assert.deepEqual(sent, [], "the toggle waits for the create");
  server.calls[0].resolve({ id: "42" });
  const flushed = await flushing;

  assert.equal(flushed.settled, 2);
  assert.deepEqual(sent, [{ id: "42", done: true }]);
});

test("a real id is written into queued entries, so they keep it", async () => {
  const ids = createIdRegistry();
  const storage = createMemoryOutboxStorage();
  const offline = async () => { throw new TypeError("Failed to fetch"); };
  const flow = createFlow({ name: "rename", action: offline });
  const outbox = createMutationOutbox({ storage, flows: [flow], ids });
  const id = ids.create();
  ids.begin(id);
  ids.queue(id);
  await runFlow(flow, { id, title: "x" }, { ids, outbox });

  ids.begin(id);
  ids.settle(id, "42");
  await until(() => outbox.getSnapshot()[0]?.input.id === "42");

  assert.deepEqual((await storage.list())[0].input, { id: "42", title: "x" });
});

test("a tempId.to that throws fails the waiting runs and is reported in hookErrors", async () => {
  const ids = createIdRegistry();
  const createTodo = createFlow({ name: "createTodo", action: async () => ({}), tempId: { from: (input) => input.id, to: () => { throw new Error("no id in result"); } } });
  const toggleTodo = createFlow({ name: "toggleTodo", action: async () => {} });
  const id = ids.create();

  const [created, toggled] = await Promise.all([
    runFlow(createTodo, { id }, { ids }),
    runFlow(toggleTodo, { id }, { ids }),
  ]);

  assert.equal(created.status, "success");
  assert.equal(created.hookErrors[0].message, "no id in result");
  assert.equal(toggled.error.reason, "failed");
});

test("useResolvedId re-renders a link when the real id arrives", async () => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  // Node 20 has no global navigator; react-dom reads it.
  if (!globalThis.navigator) Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const React = (await import("react")).default;
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { useResolvedId } = await import("../packages/mutaflow/dist/react.js");

  const ids = createIdRegistry();
  const id = ids.create();
  ids.begin(id);
  function Link() {
    return React.createElement("a", { href: `/todos/${useResolvedId(id, ids)}` });
  }
  const container = document.createElement("div");
  const root = createRoot(container);

  await act(async () => root.render(React.createElement(Link)));
  assert.equal(container.querySelector("a").getAttribute("href"), `/todos/${id}`);

  await act(async () => ids.settle(id, "42"));
  assert.equal(container.querySelector("a").getAttribute("href"), "/todos/42");
  await act(async () => root.unmount());
});
