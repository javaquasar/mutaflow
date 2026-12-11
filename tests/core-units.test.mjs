// The building blocks of the core, tested on their own where the runs that use
// them do not reach every case: the layered store, and the registry of
// temporary ids. Written from the mutants that survived `npm run test:mutation`.
import test from "node:test";
import assert from "node:assert/strict";

import { createResourceStore } from "../packages/mutaflow/dist/index.js";
import { createIdRegistry, DependencyError, isDependencyError } from "../packages/mutaflow/dist/core/tempIds.js";

// --- The layered store --------------------------------------------------------

test("store: an unknown target has no value, no layers and nothing to remove or commit", () => {
  const store = createResourceStore();
  let calls = 0;
  store.subscribe("todos", () => (calls += 1));
  assert.equal(store.has("todos"), false);
  assert.equal(store.get("todos"), undefined);
  assert.equal(store.getConfirmed("todos"), undefined);
  assert.equal(store.pendingLayers("todos"), 0);
  assert.equal(store.removeLayer("todos", "run-1"), false);
  assert.equal(store.commitLayer("todos", "run-1"), false);
  assert.equal(store.has("todos"), false, "asking does not create it");
  assert.equal(calls, 0);
});

test("store: register sets a first value only; set and addLayer create a target", () => {
  const store = createResourceStore();
  store.register("count", 1);
  assert.equal(store.has("count"), true);
  assert.equal(store.get("count"), 1);
  assert.equal(store.getConfirmed("count"), 1);
  store.register("count", 2);
  assert.equal(store.get("count"), 1, "a second register keeps the value");

  store.set("set-first", "a");
  assert.equal(store.has("set-first"), true);
  assert.equal(store.get("set-first"), "a");

  store.addLayer("layer-first", "run-1", (value) => [...(value ?? []), "x"]);
  assert.equal(store.has("layer-first"), true);
  assert.deepEqual(store.get("layer-first"), ["x"]);
  assert.equal(store.getConfirmed("layer-first"), undefined);
  assert.equal(store.removeLayer("layer-first", "run-2"), false, "another run's layer is not there");
  assert.equal(store.pendingLayers("layer-first"), 1);
});

test("store: listeners get no arguments, a layer replaced in place notifies them, and unsubscribing stops one listener only", () => {
  const store = createResourceStore();
  store.register("n", 0);
  const first = [];
  const second = [];
  const stopFirst = store.subscribe("n", (...args) => first.push(args));
  const stopSecond = store.subscribe("n", (...args) => second.push(args));

  store.addLayer("n", "run-1", (value) => value + 1);
  store.addLayer("n", "run-1", (value) => value + 2); // the same run again, e.g. restored by an outbox
  assert.equal(store.get("n"), 2);
  assert.equal(store.pendingLayers("n"), 1);
  assert.deepEqual(first, [[], []]);

  stopFirst();
  stopFirst(); // twice is harmless
  store.set("n", 10);
  assert.equal(first.length, 2, "the first listener is gone");
  assert.equal(second.length, 3, "the second still listens");

  stopSecond();
  store.set("n", 20);
  assert.equal(second.length, 3);
  const third = [];
  store.subscribe("n", () => third.push(1));
  store.set("n", 30);
  assert.equal(third.length, 1, "a listener added after all left is called");
});

// --- Temporary ids -----------------------------------------------------------

test("DependencyError says whether the create failed or waits in an outbox", () => {
  const cause = new Error("500");
  const failed = new DependencyError("failed", "tmp_1", cause);
  assert.equal(failed.name, "DependencyError");
  assert.equal(failed.reason, "failed");
  assert.equal(failed.tempId, "tmp_1");
  assert.equal(failed.cause, cause);
  assert.equal(failed.message, "The change that creates tmp_1 failed, so this change cannot be saved.");
  const queued = new DependencyError("queued", "tmp_2");
  assert.equal(queued.message, "The change that creates tmp_2 is waiting to be sent; this change waits with it.");
  assert.equal("cause" in queued, false);

  // Revived from another tab or a recording: a plain Error with the name and the id.
  assert.equal(isDependencyError(Object.assign(new Error("x"), { name: "DependencyError", tempId: "tmp_1" })), true);
  assert.equal(isDependencyError(Object.assign(new Error("x"), { name: "DependencyError" })), false);
  assert.equal(isDependencyError(Object.assign(new Error("x"), { tempId: "tmp_1" })), false);
});

const nest = (depth, leaf, wrap = (value) => ({ a: value })) => {
  let value = leaf;
  for (let i = 0; i < depth; i += 1) value = wrap(value);
  return value;
};

test("temp ids are found in plain objects and arrays nested 32 deep, not deeper and not in class instances", () => {
  const ids = createIdRegistry();
  const id = ids.create();
  ids.begin(id);
  ids.settle(id, "real-1");

  for (const wrap of [(value) => ({ a: value }), (value) => [value]]) {
    assert.equal(ids.references(nest(33, id, wrap)), true);
    assert.equal(ids.references(nest(34, id, wrap)), false);
    assert.deepEqual(ids.rewriteKnown(nest(33, id, wrap)), nest(33, "real-1", wrap));
    const deeper = nest(34, id, wrap);
    assert.equal(ids.rewriteKnown(deeper), deeper);
  }

  const bare = Object.assign(Object.create(null), { id });
  assert.equal(ids.references(bare), true, "an object without a prototype is plain");
  assert.equal(ids.rewriteKnown(bare).id, "real-1");

  class Todo {
    constructor() {
      this.id = id;
    }
  }
  const todo = new Todo();
  assert.equal(ids.references({ todo }), false);
  assert.equal(ids.rewriteKnown({ todo, other: id }).todo, todo, "an instance is passed as it is");
  assert.equal(ids.references(new Map([["id", id]])), false);
  assert.equal(ids.references(null), false);
  assert.equal(ids.references(42), false);
  assert.equal(ids.references({ id: "not-a-temp-id" }), false);
  assert.equal(ids.references({ id }, id), false, "the id a run creates is not one it waits for");
  assert.equal(ids.references({ id, also: id }, "something-else"), true);
});

test("rewriting copies only the branches that change, and keeps the value when nothing changes", () => {
  const ids = createIdRegistry();
  const id = ids.create();
  ids.begin(id);
  ids.settle(id, "real-1");

  const value = { untouched: { title: "Milk" }, list: [{ n: 1 }, id], parent: { id } };
  const rewritten = ids.rewriteKnown(value);
  assert.notEqual(rewritten, value);
  assert.equal(rewritten.untouched, value.untouched);
  assert.equal(rewritten.list[0], value.list[0]);
  assert.equal(rewritten.list[1], "real-1");
  assert.deepEqual(rewritten.parent, { id: "real-1" });
  assert.equal(value.parent.id, id, "the input is not changed");

  const plain = { title: "Milk", tags: ["a"] };
  assert.equal(ids.rewriteKnown(plain), plain);

  // A pending id is not known yet: it stays.
  const pending = ids.create();
  ids.begin(pending);
  const waiting = { id: pending };
  assert.equal(ids.rewriteKnown(waiting), waiting);
});

test("rewrite waits for a pending id, with or without a signal, and fails as its create did", { timeout: 5_000 }, async () => {
  const ids = createIdRegistry();
  const id = ids.create();
  ids.begin(id);
  const withoutSignal = ids.rewrite({ parent: id });
  const controller = new AbortController();
  const withSignal = ids.rewrite([id], controller.signal);
  ids.settle(id, "real-1");
  assert.deepEqual(await withoutSignal, { parent: "real-1" });
  assert.deepEqual(await withSignal, ["real-1"]);

  const failing = ids.create();
  ids.begin(failing);
  const waiting = ids.rewrite({ parent: failing });
  const cause = new Error("500");
  ids.fail(failing, cause);
  await assert.rejects(waiting, (error) => error instanceof DependencyError && error.reason === "failed" && error.cause === cause);
  await assert.rejects(ids.rewrite({ parent: failing }), (error) => error.reason === "failed", "and so does a run that comes later");

  const queued = ids.create();
  ids.begin(queued);
  const waitingQueued = ids.rewrite({ parent: queued });
  ids.queue(queued);
  await assert.rejects(waitingQueued, (error) => error.reason === "queued");
  await assert.rejects(ids.rewrite({ parent: queued }), (error) => error.reason === "queued");
});

test("a run that waits for an id is cancelled by its signal, and the others still get the id", { timeout: 5_000 }, async () => {
  const ids = createIdRegistry();
  const id = ids.create();
  ids.begin(id);
  const controller = new AbortController();
  const cancelled = ids.rewrite({ id }, controller.signal);
  const other = ids.rewrite({ id });
  controller.abort();
  await assert.rejects(cancelled, (error) => error.name === "AbortError" && error.message === "Mutation cancelled");
  ids.settle(id, "real-1");
  assert.deepEqual(await other, { id: "real-1" });

  const aborted = new AbortController();
  aborted.abort();
  const late = ids.create();
  ids.begin(late);
  await assert.rejects(ids.rewrite({ late }, aborted.signal), (error) => error.name === "AbortError");
});

test("begin keeps an id that is pending or has its real id; a failed or queued one can be tried again", { timeout: 5_000 }, async () => {
  const ids = createIdRegistry();
  const id = ids.create();
  ids.begin(id);
  const waiting = ids.rewrite({ id });
  ids.begin(id); // the outbox sends the create again: the runs that wait keep waiting
  ids.settle(id, "real-1");
  assert.deepEqual(await waiting, { id: "real-1" });
  ids.begin(id);
  assert.equal(ids.status(id), "resolved");
  assert.equal(ids.resolve(id), "real-1");
  ids.fail(id, new Error("late"));
  ids.queue(id);
  assert.equal(ids.status(id), "resolved", "a late failure does not take the real id back");

  const retried = ids.create();
  ids.begin(retried);
  ids.fail(retried, new Error("500"));
  assert.equal(ids.status(retried), "failed");
  ids.begin(retried);
  assert.equal(ids.status(retried), "pending");
  ids.queue(retried);
  ids.begin(retried);
  assert.equal(ids.status(retried), "pending");
  assert.equal(ids.status("unknown"), undefined);
  assert.equal(ids.resolve("unknown"), "unknown");
});

test("listeners of the registry hear each id that gets its real id, until they unsubscribe", () => {
  const ids = createIdRegistry();
  const heard = [];
  const stop = ids.subscribe((...args) => heard.push(args));
  const first = ids.create("todo");
  assert.match(first, /^todo_[a-z0-9]+$/);
  ids.begin(first);
  ids.settle(first, "real-1");
  stop();
  const second = ids.create();
  ids.begin(second);
  ids.settle(second, "real-2");
  assert.deepEqual(heard, [[first, "real-1"]]);
});
