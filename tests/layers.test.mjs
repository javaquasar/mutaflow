// Optimistic layers: updates of runs in flight sit on top of the confirmed
// value, survive fresh data from the server, and roll back one by one.
import test from "node:test";
import assert from "node:assert/strict";

import { createFlow, createResourceStore, runFlow } from "../packages/mutaflow/dist/index.js";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const toggle = (action) =>
  createFlow({
    name: "toggleTodo",
    action,
    optimistic: {
      target: "todos",
      apply: (todos, input) => todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)),
    },
  });

const initial = () => [
  { id: "a", title: "Milk", done: false },
  { id: "b", title: "Bread", done: false },
];

test("fresh data from the server keeps the update of a run still in flight", async () => {
  const store = createResourceStore({ todos: initial() });
  const answer = deferred();
  const running = runFlow(
    toggle(() => answer.promise),
    { id: "a", done: true },
    { store },
  );

  // A refetch lands (another user renamed Bread) before the toggle is answered.
  store.set("todos", [
    { id: "a", title: "Milk", done: false },
    { id: "b", title: "Rye bread", done: false },
  ]);

  assert.deepEqual(store.get("todos"), [
    { id: "a", title: "Milk", done: true },
    { id: "b", title: "Rye bread", done: false },
  ]);
  assert.deepEqual(store.getConfirmed("todos")[0], { id: "a", title: "Milk", done: false });
  assert.equal(store.pendingLayers("todos"), 1);

  answer.resolve({ ok: true });
  assert.equal((await running).status, "success");
  assert.equal(store.pendingLayers("todos"), 0);
  assert.deepEqual(store.getConfirmed("todos"), store.get("todos"));
  assert.equal(store.get("todos")[0].done, true);
});

test("a run that fails takes away only its own update, not a newer run's", async () => {
  const store = createResourceStore({ todos: initial() });
  const first = deferred();
  const second = deferred();
  const flow = toggle((input) => (input.id === "a" ? first.promise : second.promise));

  const a = runFlow(flow, { id: "a", done: true }, { store });
  const b = runFlow(flow, { id: "b", done: true }, { store });
  first.reject(new Error("500"));

  const failed = await a;
  assert.equal(failed.rolledBack, true);
  assert.deepEqual(
    store.get("todos").map((todo) => todo.done),
    [false, true],
    "b's update stays",
  );

  second.resolve({});
  await b;
  assert.deepEqual(
    store.get("todos").map((todo) => todo.done),
    [false, true],
  );
  assert.equal(store.pendingLayers("todos"), 0);
});

test("an update that no longer applies to fresh data is skipped, not thrown", async () => {
  const store = createResourceStore({ todo: { id: "a", title: "Milk" } });
  const answer = deferred();
  const rename = createFlow({
    name: "rename",
    action: () => answer.promise,
    optimistic: {
      target: "todo",
      apply: (todo, input) => {
        if (!todo) throw new Error("gone");
        return { ...todo, title: input.title };
      },
    },
  });

  const running = runFlow(rename, { title: "Oat milk" }, { store });
  assert.equal(store.get("todo").title, "Oat milk");

  store.set("todo", undefined); // deleted by someone else
  assert.equal(store.get("todo"), undefined);

  answer.reject(new Error("404"));
  assert.equal((await running).status, "error");
  assert.equal(store.get("todo"), undefined);
});

test("reconcile gets the confirmed value with this run's update, not the updates of other runs in flight", async () => {
  const store = createResourceStore({ count: 0 });
  const seen = [];
  const slow = deferred();
  const increment = createFlow({
    name: "increment",
    action: (input) => (input.slow ? slow.promise : Promise.resolve({ count: input.by })),
    optimistic: { target: "count", apply: (count, input) => count + input.by },
    reconcile: {
      target: "count",
      onSuccess: (confirmed, _result) => {
        seen.push(confirmed);
        return confirmed;
      },
    },
  });

  const pending = runFlow(increment, { by: 10, slow: true }, { store });
  await runFlow(increment, { by: 1 }, { store });

  assert.deepEqual(seen, [1], "the slow run's +10 is not in the confirmed value yet");
  assert.equal(store.get("count"), 11);

  slow.resolve({});
  await pending;
  assert.deepEqual(seen, [1, 11]);
  assert.equal(store.getConfirmed("count"), 11);
});

test("reconcile of another resource changes that resource's confirmed value", async () => {
  const store = createResourceStore({ todos: initial(), stats: { done: 0 } });
  const flow = createFlow({
    name: "toggle",
    action: async () => ({ done: 1 }),
    optimistic: { target: "todos", apply: (todos) => todos.map((todo) => ({ ...todo, done: true })) },
    reconcile: { target: "stats", onSuccess: (stats, result) => ({ done: stats.done + result.done }) },
  });

  const run = await runFlow(flow, {}, { store });

  assert.equal(run.status, "success");
  assert.deepEqual(store.get("stats"), { done: 1 });
  assert.ok(store.get("todos").every((todo) => todo.done));
  assert.equal(store.pendingLayers("todos"), 0);
});

test("optimistic.onSuccess replaces the temporary item in the confirmed value", async () => {
  const store = createResourceStore({ todos: [] });
  const flow = createFlow({
    name: "create",
    action: async (input) => ({ id: "42", title: input.title }),
    optimistic: {
      target: "todos",
      apply: (todos, input) => [...todos, { id: "temp", title: input.title }],
      onSuccess: (todos, result) => todos.map((todo) => (todo.id === "temp" ? result : todo)),
    },
  });

  await runFlow(flow, { title: "Milk" }, { store });

  assert.deepEqual(store.getConfirmed("todos"), [{ id: "42", title: "Milk" }]);
});

test("a flow with a custom rollback keeps writing the value back itself", async () => {
  const store = createResourceStore({ todos: initial() });
  const flow = createFlow({
    name: "toggle",
    action: async () => {
      throw new Error("500");
    },
    optimistic: {
      target: "todos",
      apply: (todos) => todos.map((todo) => ({ ...todo, done: true })),
      rollback: (todos) => todos.map((todo) => ({ ...todo, done: false, failed: true })),
    },
  });

  await runFlow(flow, {}, { store });

  assert.ok(store.get("todos").every((todo) => todo.failed));
  assert.equal(store.pendingLayers("todos"), 0);
});

test("the view keeps its reference between reads and notifies on every change", () => {
  const store = createResourceStore({ list: [1] });
  const notified = [];
  store.subscribe("list", () => notified.push(store.get("list")));

  assert.equal(store.get("list"), store.get("list"));
  store.addLayer("list", "r1", (list) => [...list, 2]);
  store.set("list", [0]);
  store.removeLayer("list", "r1");

  assert.deepEqual(notified, [[1, 2], [0, 2], [0]]);
  assert.equal(store.removeLayer("list", "missing"), false);
  assert.equal(store.commitLayer("list", "missing"), false);
  assert.throws(
    () =>
      store.addLayer("list", "bad", () => {
        throw new Error("no");
      }),
    /no/,
  );
  assert.equal(store.pendingLayers("list"), 0, "a layer whose apply throws is not added");
  assert.deepEqual(store.snapshot(), { list: [0] });
});

test("update changes the confirmed value and keeps the layers on top", () => {
  const store = createResourceStore({ n: 1 });
  store.addLayer("n", "r1", (n) => n * 10);

  store.update("n", (confirmed) => confirmed + 1);

  assert.equal(store.getConfirmed("n"), 2);
  assert.equal(store.get("n"), 20);
});
