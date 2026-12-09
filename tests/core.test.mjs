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

  assert.deepEqual(remove.apply?.(items, { id: "1" }), [
    { id: "2", title: "Second", completed: false },
  ]);

  assert.deepEqual(replace.apply?.(items, { id: "1", title: "Updated" }), [
    { id: "1", title: "Updated", completed: true },
    { id: "2", title: "Second", completed: false },
  ]);
});

test("onSuccess and onError get the run's full context, like afterSuccess and afterError", async () => {
  const seen = [];
  const ok = createFlow({
    name: "hooksOk",
    action: async (input) => ({ id: input.id }),
    meta: { source: "test" },
    onSuccess: (ctx) => seen.push(["onSuccess", ctx]),
    afterSuccess: (ctx) => seen.push(["afterSuccess", ctx]),
  });
  await runFlow(ok, { id: "a" });

  const failing = createFlow({
    name: "hooksFail",
    action: async () => { throw new Error("nope"); },
    onError: (ctx) => seen.push(["onError", ctx]),
    afterError: (ctx) => seen.push(["afterError", ctx]),
  });
  const failed = await runFlow(failing, { id: "b" });
  assert.equal(failed.status, "error");

  const [onSuccess, afterSuccess, onError, afterError] = seen;
  assert.equal(onSuccess[0], "onSuccess");
  assert.deepEqual(onSuccess[1].result, { id: "a" });
  assert.equal(typeof onSuccess[1].flowId, "string");
  assert.equal(onSuccess[1].attempt, 1);
  assert.ok(Array.isArray(onSuccess[1].invalidations));
  assert.equal(afterSuccess[1], onSuccess[1]);
  assert.equal(onError[0], "onError");
  assert.equal(onError[1].error.message, "nope");
  assert.equal(onError[1].cancelled, false);
  assert.deepEqual(onError[1].input, { id: "b" });
  assert.equal(afterError[1], onError[1]);
});
