// One change on several resources: `optimistic.also`, and `queriesTarget` for
// every query under a key. They are shown, confirmed and rolled back together.
import test from "node:test";
import assert from "node:assert/strict";

import { dehydrate, hydrate, notifyManager, QueryClient, QueryObserver } from "@tanstack/query-core";

import { createFlow, createResourceStore, createTempId, defineResource, optimistic, runFlow } from "../packages/mutaflow/dist/index.js";
import { createMemoryOutboxStorage, createMutationOutbox } from "../packages/mutaflow/dist/outbox.js";
import { createQueryCacheStore, queriesTarget, queryKeyOf, queryTarget } from "../packages/mutaflow/dist/query.js";
import { createSwrStore } from "../packages/mutaflow/dist/swr.js";

const milk = { id: "1", title: "Milk", done: false };
const eggs = { id: "2", title: "Eggs", done: true };
const tick = (todo) => (todo.done ? `${todo.title}+` : todo.title);
const show = (value) => (Array.isArray(value) ? value.map(tick).join(" ") : value === undefined ? undefined : tick(value));

function gate() {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => ((resolve = ok), (reject = fail)));
  return { promise, resolve, reject };
}

const matches = (todo, filter) => filter?.done === undefined || todo.done === filter.done;

/** Sets `done` in every list, and drops the todo from the lists whose filter it no longer matches. */
function setDone(todos, input, target) {
  const filter = target && queryKeyOf(target)[2];
  return todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)).filter((todo) => matches(todo, filter));
}

function queryApp(action) {
  const queryClient = new QueryClient();
  const store = createQueryCacheStore(queryClient);
  queryClient.setQueryData(["todos", "list", {}], [milk, eggs]);
  queryClient.setQueryData(["todos", "list", { done: false }], [milk]);
  queryClient.setQueryData(["todos", "item", "1"], milk);
  queryClient.setQueryData(["todos", "item", "2"], eggs);
  const flow = createFlow({
    name: "setDone",
    action,
    optimistic: {
      target: queriesTarget(["todos", "list"]),
      apply: setDone,
      also: (input) => [optimistic.patch(queryTarget(["todos", "item", input.id]), (todo) => ({ ...todo, done: input.done }))],
    },
  });
  const looks = () =>
    [
      ["list", {}],
      ["list", { done: false }],
      ["item", "1"],
      ["item", "2"],
    ].map((key) => show(queryClient.getQueryData(["todos", ...key])));
  return { queryClient, store, flow, looks };
}

const before = ["Milk Eggs+", "Milk", "Milk", "Eggs+"];
const after = ["Milk+ Eggs+", "", "Milk+", "Eggs+"];

test("a change shows in every list, by its filter, and on the page of the item, and is confirmed in all of them", async () => {
  const answer = gate();
  const { store, flow, looks } = queryApp(() => answer.promise);
  assert.deepEqual(looks(), before);

  const run = runFlow(flow, { id: "1", done: true }, { store });
  assert.deepEqual(looks(), after);
  assert.equal(store.pendingLayers(queriesTarget(["todos", "list"])), 1);

  answer.resolve({});
  assert.equal((await run).status, "success");
  assert.deepEqual(looks(), after);
  assert.equal(store.pendingLayers(queriesTarget(["todos", "list"])), 0);
  assert.equal(store.pendingLayers(queryTarget(["todos", "item", "1"])), 0);
  store.dispose();
});

test("a refused change is taken back everywhere, and another run's change stays", async () => {
  const answers = { 1: gate(), 2: gate() };
  const { store, flow, looks } = queryApp((input) => answers[input.id].promise);
  const refused = runFlow(flow, { id: "1", done: true }, { store });
  const saved = runFlow(flow, { id: "2", done: false }, { store });
  assert.deepEqual(looks(), ["Milk+ Eggs", "", "Milk+", "Eggs"]);

  answers[1].reject(new Error("refused"));
  const result = await refused;
  assert.equal(result.status, "error");
  assert.equal(result.rolledBack, true);
  assert.deepEqual(looks(), ["Milk Eggs", "Milk", "Milk", "Eggs"]);

  answers[2].resolve({});
  await saved;
  assert.deepEqual(looks(), ["Milk Eggs", "Milk", "Milk", "Eggs"]);
  store.dispose();
});

test("a list that is opened while a change is on its way shows the change from its first data", async () => {
  const answer = gate();
  const { queryClient, store, flow } = queryApp(() => answer.promise);
  const run = runFlow(flow, { id: "1", done: true }, { store });

  const queryKey = ["todos", "list", { page: 2 }];
  const looks = [];
  // The server answers with what it had before the change.
  const observer = new QueryObserver(queryClient, { queryKey, queryFn: async () => [milk, eggs] });
  const stop = observer.subscribe(
    // As useQuery subscribes: React renders once per batch, with the result as it is then.
    notifyManager.batchCalls(() => {
      const { data } = observer.getCurrentResult();
      if (data) looks.push(show(data));
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual([...new Set(looks)], ["Milk+ Eggs+"]);

  answer.reject(new Error("refused"));
  await run;
  assert.equal(show(queryClient.getQueryData(queryKey)), "Milk Eggs+");

  // Lists under another key, and a list opened after the run, are left alone.
  assert.equal(store.has(queriesTarget(["todos", "list"])), true);
  assert.equal(store.has(queriesTarget(["notes"])), false);
  stop();
  store.dispose();
});

test("a list restored from disk while a change is on its way shows the change", async () => {
  const old = new QueryClient();
  old.setQueryData(["todos", "list", { page: 3 }], [milk]);
  const answer = gate();
  const { queryClient, store, flow } = queryApp(() => answer.promise);
  const run = runFlow(flow, { id: "1", done: true }, { store });
  hydrate(queryClient, dehydrate(old));
  assert.equal(show(queryClient.getQueryData(["todos", "list", { page: 3 }])), "Milk+");
  answer.reject(new Error("refused"));
  await run;
  assert.equal(show(queryClient.getQueryData(["todos", "list", { page: 3 }])), "Milk");
  store.dispose();
});

test("an optimistic update leaves the age of a query, and its invalidation, as they were", async () => {
  const answer = gate();
  const { queryClient, store, flow } = queryApp(() => answer.promise);
  const key = ["todos", "list", {}];
  const updatedAt = Date.now() - 60_000;
  queryClient.setQueryData(key, [milk, eggs], { updatedAt });
  await queryClient.invalidateQueries({ queryKey: key });

  const run = runFlow(flow, { id: "1", done: true }, { store });
  const state = () => {
    const { dataUpdatedAt, isInvalidated } = queryClient.getQueryState(key);
    return { dataUpdatedAt, isInvalidated };
  };
  assert.deepEqual(state(), { dataUpdatedAt: updatedAt, isInvalidated: true });
  answer.reject(new Error("refused"));
  await run;
  assert.deepEqual(state(), { dataUpdatedAt: updatedAt, isInvalidated: true });
  store.dispose();
});

test("a cache cleared while a change is on its way, e.g. at sign-out, stays empty", async () => {
  for (const outcome of ["resolve", "reject"]) {
    const answer = gate();
    const { queryClient, store, flow } = queryApp(() => answer.promise);
    const run = runFlow(flow, { id: "1", done: true }, { store });
    queryClient.clear();
    answer[outcome](new Error("refused"));
    await run;
    assert.deepEqual(
      queryClient
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data)
        .filter(Boolean),
      [],
    );
    store.dispose();
  }
});

test("queriesTarget stands for several queries: reading or writing it as one says so", () => {
  const { store } = queryApp(async () => {});
  const target = queriesTarget(["todos", "list"]);
  assert.equal(target, '["todos","list"]*');
  assert.throws(() => store.set(target, []), /stands for several queries/);
  assert.throws(() => store.update(target, () => []), /stands for several queries/);
  assert.throws(() => store.register(target, []), /stands for several queries/);
  assert.equal(store.removeLayer(target, "unknown"), false);
  assert.equal(store.commitLayer(target, "unknown"), false);
  store.dispose();
});

test("an update that throws on one list shows nothing anywhere, and the action is not called", async () => {
  let calls = 0;
  const { queryClient, store, looks } = queryApp();
  queryClient.setQueryData(["todos", "list", { broken: true }], { pages: [] });
  const flow = createFlow({
    name: "setDone",
    action: async () => (calls += 1),
    optimistic: {
      also: (input) => [
        optimistic.patch(queryTarget(["todos", "item", "1"]), (todo) => ({ ...todo, done: true })),
        { target: queriesTarget(["todos", "list"]), apply: (todos) => setDone(todos, input) },
      ],
    },
  });
  const result = await runFlow(flow, { id: "1", done: true }, { store });
  assert.equal(result.status, "error");
  assert.equal(calls, 0);
  assert.deepEqual(looks(), before);
  store.dispose();
});

const list = defineResource("list");
const count = defineResource("count");
const missing = defineResource("missing");

for (const [name, create] of [
  ["createResourceStore", () => createResourceStore({ list: [milk], count: 1 })],
  [
    "createSwrStore",
    () => {
      const store = createSwrStore();
      store.register(list, [milk]);
      store.register(count, 1);
      return store;
    },
  ],
]) {
  test(`${name}: also changes other resources, two updates of one resource add up, and onSuccess gets the result`, async () => {
    const store = create();
    const answers = [];
    const add = createFlow({
      name: "add",
      action: () => new Promise((resolve, reject) => answers.push({ resolve, reject })),
      optimistic: {
        target: list,
        apply: (todos, input) => [...todos, { id: "temp", title: input.title, done: false }],
        onSuccess: (todos, result) => todos.map((todo) => (todo.id === "temp" ? result : todo)),
        also: () => [
          { target: count, apply: (value) => value + 1, onSuccess: (value, result) => value + result.bonus },
          optimistic.patch(count, (value) => value * 10),
          optimistic.patch(missing, () => assert.fail("not loaded: nothing to change")),
        ],
      },
    });

    let run = runFlow(add, { title: "Tea" }, { store });
    assert.equal(show(store.get(list)), "Milk Tea");
    assert.equal(store.get(count), 20);
    answers[0].reject(new Error("refused"));
    await run;
    assert.equal(show(store.get(list)), "Milk");
    assert.equal(store.get(count), 1);

    run = runFlow(add, { title: "Tea" }, { store });
    answers[1].resolve({ id: "9", title: "Tea", done: false, bonus: 5 });
    assert.equal((await run).status, "success");
    assert.equal(store.get(list)[1].id, "9");
    assert.equal(store.getConfirmed(count), 70);
    assert.equal(store.get(missing), undefined);
  });
}

test("also works with a custom rollback, and says what it needs from a store", async () => {
  const flow = (also) =>
    createFlow({
      name: "add",
      action: async () => {
        throw new Error("refused");
      },
      optimistic: { target: list, apply: (todos) => [...todos, eggs], rollback: (todos) => todos.slice(0, -1), also },
    });
  const store = createResourceStore({ list: [milk], count: 1 });
  const seen = [];
  store.subscribe(count, () => seen.push(store.get(count)));
  await runFlow(
    flow(() => [optimistic.patch(count, (value) => value + 1)]),
    {},
    { store },
  );
  assert.deepEqual([show(store.get(list)), store.get(count), seen], ["Milk", 1, [2, 1]]);

  const { addLayer: _add, ...plain } = createResourceStore({ list: [milk], count: 1 });
  const result = await runFlow(
    flow(() => [optimistic.patch(count, (value) => value + 1)]),
    {},
    { store: plain },
  );
  assert.match(String(result.error), /needs a store with layers/);
  assert.equal(result.attempts, 0);
  const noTarget = await runFlow(
    flow(() => [{ apply: () => 1 }]),
    {},
    { store },
  );
  assert.match(String(noTarget.error), /needs a `target` and `apply`/);
});

test("an onSuccess of also that throws fails the run, and leaves no update behind", async () => {
  const store = createResourceStore({ list: [milk], count: 1, other: 1 });
  const flow = createFlow({
    name: "add",
    action: async () => ({}),
    optimistic: {
      also: () => [
        {
          target: count,
          apply: (value) => value + 1,
          onSuccess: () => {
            throw new Error("bad onSuccess");
          },
        },
        optimistic.patch(defineResource("other"), (value) => value + 1),
      ],
    },
  });
  const result = await runFlow(flow, {}, { store });
  assert.match(String(result.error), /bad onSuccess/);
  assert.deepEqual([store.pendingLayers(count), store.pendingLayers("other"), store.get("other")], [0, 0, 2]);
});

test("outbox: a change made offline stays in every list, after a reload too, until it is sent or discarded", async () => {
  for (const end of ["sent", "discarded"]) {
    const storage = createMemoryOutboxStorage();
    let online = false;
    const action = async () => {
      if (!online) throw new TypeError("Failed to fetch");
      return {};
    };
    const first = queryApp(action);
    const outbox = createMutationOutbox({ storage, flows: [first.flow], store: first.store });
    const run = await runFlow(first.flow, { id: "1", done: true }, { store: first.store, outbox });
    assert.equal(run.queued, true);
    assert.deepEqual(first.looks(), after);

    // Reloaded: the lists are loaded again, without the change.
    const second = queryApp(action);
    assert.deepEqual(second.looks(), before);
    const reloaded = createMutationOutbox({ storage, flows: [second.flow], store: second.store });
    await reloaded.refresh();
    assert.deepEqual(second.looks(), after);

    if (end === "sent") {
      online = true;
      await reloaded.flush({ force: true });
      assert.deepEqual(second.looks(), after);
    } else {
      await reloaded.discard(reloaded.getSnapshot()[0].mutationId);
      assert.deepEqual(second.looks(), before);
    }
    assert.deepEqual(await storage.list(), []);
    assert.equal(second.store.pendingLayers(queriesTarget(["todos", "list"])), 0);
    first.store.dispose();
    second.store.dispose();
  }
});

test("outbox: a queued change of an item with a temporary id moves to its real id, and leaves nothing on the old one", async () => {
  const store = createResourceStore({});
  const storage = createMemoryOutboxStorage();
  const tempId = createTempId();
  let online = false;
  const send = (result) => async (input) => {
    if (!online) throw new TypeError("Failed to fetch");
    return result(input);
  };
  const create = createFlow({
    name: "create",
    action: send(() => ({ id: "real" })),
    tempId: { from: (input) => input.id, to: (result) => result.id },
  });
  const rename = createFlow({
    name: "rename",
    action: send((input) => input),
    optimistic: { also: (input) => [optimistic.patch(defineResource(`item:${input.id}`), (item) => ({ ...item, title: input.title }))] },
  });
  store.register(`item:${tempId}`, { title: "Milk" });
  store.register("item:real", { title: "Milk" });
  const outbox = createMutationOutbox({ storage, flows: [create, rename], store });
  await runFlow(create, { id: tempId }, { store, outbox });
  const queued = await runFlow(rename, { id: tempId, title: "Oat milk" }, { store, outbox });
  assert.equal(queued.queued, true);
  assert.equal(store.get(`item:${tempId}`).title, "Oat milk");

  online = true;
  await outbox.flush({ force: true });
  await outbox.flush({ force: true });
  assert.deepEqual(await storage.list(), []);
  assert.equal(store.pendingLayers(`item:${tempId}`), 0);
  assert.equal(store.pendingLayers("item:real"), 0);
  const titles = [store.get(`item:${tempId}`).title, store.get("item:real").title];
  assert.ok(titles.includes("Oat milk"), titles.join());
});

test("coalesced runs that are queued show the merged change on every resource it touches", async () => {
  const store = createResourceStore({ a: 0, b: 0 });
  const save = createFlow({
    name: "save",
    action: async () => {
      throw new TypeError("Failed to fetch");
    },
    coalesce: { merge: (earlier, later) => ({ ...earlier, ...later }) },
    optimistic: { also: (input) => Object.entries(input).map(([key, value]) => optimistic.patch(defineResource(key), () => value)) },
  });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [save], store });
  const results = await Promise.all([runFlow(save, { a: 1 }, { store, outbox }), runFlow(save, { b: 2 }, { store, outbox })]);
  assert.ok(results.every((result) => result.queued));
  assert.deepEqual([store.get("a"), store.get("b")], [1, 2]);
  assert.deepEqual([store.pendingLayers("a"), store.pendingLayers("b")], [1, 1]);
  await outbox.discard(outbox.getSnapshot()[0].mutationId);
  assert.deepEqual([store.get("a"), store.get("b")], [0, 0]);
});
