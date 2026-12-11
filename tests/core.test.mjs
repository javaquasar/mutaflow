import test from "node:test";
import assert from "node:assert/strict";

import { createFlow, optimistic, runFlow } from "../packages/mutaflow/dist/index.js";

test("createFlow keeps action config and marks the definition", async () => {
  const action = async (input) => ({ id: `post:${input.title}` });

  const flow = createFlow({
    action,
    optimistic: optimistic.insert({
      target: "posts:list",
      position: "start",
      item: (input) => ({
        id: `temp:${input.title}`,
        title: input.title,
        pending: true,
      }),
    }),
    invalidate: [{ kind: "tag", value: "posts.list" }],
    redirect: ({ result }) => `/posts/${result.id}`,
  });

  assert.equal(flow.kind, "mutaflow.flow");
  assert.equal(flow.config.action, action);
  assert.equal(flow.config.optimistic?.target, "posts:list");
  assert.deepEqual(flow.config.invalidate, [{ kind: "tag", value: "posts.list" }]);
  assert.equal(flow.config.redirect?.({ input: { title: "Hello" }, result: { id: "post:Hello" } }), "/posts/post:Hello");
});

test("optimistic.insert adds an item at the start", () => {
  const insert = optimistic.insert({
    target: "todos:list",
    position: "start",
    item: (input) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
  });

  const result = insert.apply?.([{ id: "1", title: "Existing" }], { title: "Ship Mutaflow" });

  assert.deepEqual(result, [
    { id: "temp:Ship Mutaflow", title: "Ship Mutaflow", pending: true },
    { id: "1", title: "Existing" },
  ]);
});

test("optimistic.update, remove, and replace transform array resources", () => {
  const items = [
    { id: "1", title: "First", completed: false },
    { id: "2", title: "Second", completed: false },
  ];

  const update = optimistic.update({
    target: "todos:list",
    match: (item, input) => item.id === input.id,
    update: (item) => ({ ...item, completed: true }),
  });

  const remove = optimistic.remove({
    target: "todos:list",
    match: (item, input) => item.id === input.id,
  });

  const replace = optimistic.replace({
    target: "todos:list",
    match: (item, input) => item.id === input.id,
    replace: (_, input) => ({ id: input.id, title: input.title, completed: true }),
  });

  assert.deepEqual(update.apply?.(items, { id: "2" }), [
    { id: "1", title: "First", completed: false },
    { id: "2", title: "Second", completed: true },
  ]);

  assert.deepEqual(remove.apply?.(items, { id: "1" }), [{ id: "2", title: "Second", completed: false }]);

  assert.deepEqual(replace.apply?.(items, { id: "1", title: "Updated" }), [
    { id: "1", title: "Updated", completed: true },
    { id: "2", title: "Second", completed: false },
  ]);
});

test("onSuccess and onError get the run's full context", async () => {
  const seen = [];
  const ok = createFlow({
    name: "hooksOk",
    action: async (input) => ({ id: input.id }),
    meta: { source: "test" },
    onSuccess: (ctx) => seen.push(ctx),
  });
  await runFlow(ok, { id: "a" });

  const failing = createFlow({
    name: "hooksFail",
    action: async () => {
      throw new Error("nope");
    },
    onError: (ctx) => seen.push(ctx),
  });
  const failed = await runFlow(failing, { id: "b" });
  assert.equal(failed.status, "error");

  const [onSuccess, onError] = seen;
  assert.deepEqual(onSuccess.result, { id: "a" });
  assert.equal(typeof onSuccess.flowId, "string");
  assert.equal(onSuccess.attempt, 1);
  assert.equal(onSuccess.meta.source, "test");
  assert.ok(Array.isArray(onSuccess.invalidations));
  assert.equal(onError.error.message, "nope");
  assert.equal(onError.cancelled, false);
  assert.deepEqual(onError.input, { id: "b" });
});

test("a queued run starts after the run before it is confirmed, so it reads the new version", async () => {
  const { createResourceStore, defineResource } = await import("../packages/mutaflow/dist/index.js");
  const key = defineResource("todos");
  let server = { id: "1", done: false, version: 1 };
  const store = createResourceStore({ [key]: [{ ...server }] });
  const sent = [];
  const flow = createFlow({
    name: "toggleQueued",
    concurrency: { mode: "queue", key: (input) => input.id },
    action: async (input) => {
      sent.push(store.getConfirmed(key).find((todo) => todo.id === input.id).version);
      await new Promise((resolve) => setTimeout(resolve, 5));
      server = { ...server, done: input.done, version: server.version + 1 };
      return { ...server };
    },
    optimistic: {
      target: key,
      apply: (todos, input) => todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)),
      onSuccess: (todos, result) => todos.map((todo) => (todo.id === result.id ? result : todo)),
    },
  });

  const results = await Promise.all([true, false, true].map((done) => runFlow(flow, { id: "1", done }, { store })));

  assert.deepEqual(
    results.map((result) => result.status),
    ["success", "success", "success"],
  );
  assert.deepEqual(sent, [1, 2, 3]);
  assert.deepEqual(store.getConfirmed(key), [{ id: "1", done: true, version: 4 }]);
});
