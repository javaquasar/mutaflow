// Flows on top of the cache an app already has: TanStack Query and SWR.
// Optimistic updates are layers over the cached data, a refetch lands under
// them, and successful runs refresh what they invalidated.
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";
import { dehydrate, hydrate, QueryClient, QueryObserver } from "@tanstack/query-core";

import { createFlow, createMutationEventStore, runFlow } from "../packages/mutaflow/dist/index.js";
import {
  createQueryCacheStore,
  invalidateQueriesOnSuccess,
  queryKeyOf,
  queryTarget,
  tagQueryKey,
} from "../packages/mutaflow/dist/query.js";

// SWR renders through React: the DOM exists before react-dom loads.
const dom = new JSDOM("<!doctype html><html><body></body></html>");
globalThis.window = dom.window;
globalThis.document = dom.window.document;
if (!globalThis.navigator) Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Node = dom.window.Node;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { default: React, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: useSWR, SWRConfig, useSWRConfig } = await import("swr");
const { createSwrStore, revalidateOnSuccess, useSwrStore } = await import("../packages/mutaflow/dist/swr.js");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A server of todos; `hold()` makes the next action wait until released. */
function createServer() {
  const server = {
    todos: [
      { id: "1", title: "Oat milk", done: false },
      { id: "2", title: "Dentist", done: false },
    ],
    fetches: 0,
    gate: null,
    fetch: async () => {
      server.fetches += 1;
      return server.todos.map((todo) => ({ ...todo }));
    },
    hold() {
      let release;
      server.gate = new Promise((resolve) => {
        release = resolve;
      });
      return () => release();
    },
    toggle: async (input) => {
      if (server.gate) await server.gate;
      if (input.fail) throw Object.assign(new Error("rejected"), { name: "Rejected" });
      server.todos = server.todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo));
      return server.todos.find((todo) => todo.id === input.id);
    },
  };
  return server;
}

function toggleFlow(server, target) {
  return createFlow({
    name: "toggleTodo",
    action: server.toggle,
    optimistic: {
      target,
      apply: (todos, input) => todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)),
    },
    invalidate: [{ kind: "tag", value: "todos" }],
  });
}

const done = (todos) => todos.map((todo) => todo.done);

test("query keys and resource keys map both ways", () => {
  assert.equal(queryTarget(["todos"]), "todos");
  assert.equal(queryTarget(["todos", "t1"]), '["todos","t1"]');
  assert.deepEqual(queryKeyOf("todos"), ["todos"]);
  assert.deepEqual(queryKeyOf('["todos",{"page":2}]'), ["todos", { page: 2 }]);
  assert.deepEqual(tagQueryKey({ kind: "tag", value: "todos.byId.t1" }), ["todos", "byId", "t1"]);
  assert.equal(tagQueryKey({ kind: "path", value: "/todos" }), undefined);
});

test("TanStack Query: an optimistic update is a layer over the cached data that survives a refetch", async () => {
  const server = createServer();
  const queryClient = new QueryClient();
  const store = createQueryCacheStore(queryClient);
  const flow = toggleFlow(server, queryTarget(["todos"]));
  await queryClient.fetchQuery({ queryKey: ["todos"], queryFn: server.fetch });

  const release = server.hold();
  const running = runFlow(flow, { id: "1", done: true }, { store });
  await sleep(0);

  assert.deepEqual(done(queryClient.getQueryData(["todos"])), [true, false], "useQuery shows it at once");

  // A refetch lands while the toggle is in flight: fresh data, the toggle stays on top.
  server.todos[1] = { ...server.todos[1], title: "Dentist at 10" };
  await queryClient.fetchQuery({ queryKey: ["todos"], queryFn: server.fetch, staleTime: 0 });
  const during = queryClient.getQueryData(["todos"]);
  assert.deepEqual(done(during), [true, false]);
  assert.equal(during[1].title, "Dentist at 10");
  assert.equal(store.pendingLayers("todos"), 1);

  release();
  assert.equal((await running).status, "success");
  assert.equal(store.pendingLayers("todos"), 0);
  assert.deepEqual(done(store.getConfirmed("todos")), [true, false]);
  store.dispose();
});

test("TanStack Query: a failed run takes back only its own update", async () => {
  const server = createServer();
  const queryClient = new QueryClient();
  const store = createQueryCacheStore(queryClient);
  const flow = toggleFlow(server, queryTarget(["todos"]));
  await queryClient.fetchQuery({ queryKey: ["todos"], queryFn: server.fetch });

  const release = server.hold();
  const ok = runFlow(flow, { id: "1", done: true }, { store });
  const failing = runFlow(flow, { id: "2", done: true, fail: true }, { store });
  await sleep(0);
  assert.deepEqual(done(queryClient.getQueryData(["todos"])), [true, true]);

  release();
  assert.equal((await failing).status, "error");
  assert.equal((await ok).status, "success");
  assert.deepEqual(done(queryClient.getQueryData(["todos"])), [true, false]);
  store.dispose();
});

test("TanStack Query: observers see the optimistic data, and successful runs invalidate their queries", async () => {
  const server = createServer();
  const queryClient = new QueryClient();
  const store = createQueryCacheStore(queryClient);
  const events = createMutationEventStore();
  const stop = invalidateQueriesOnSuccess(events, queryClient);
  const flow = toggleFlow(server, queryTarget(["todos"]));

  const observer = new QueryObserver(queryClient, { queryKey: ["todos"], queryFn: server.fetch, staleTime: Infinity });
  const seen = [];
  const unsubscribe = observer.subscribe((result) => {
    if (result.data) seen.push(done(result.data));
  });
  await sleep(10);
  const fetchesBefore = server.fetches;

  await runFlow(flow, { id: "2", done: true }, { store, events });
  await sleep(10);

  assert.ok(
    seen.some((value) => value[1] === true),
    "the observer got the optimistic data",
  );
  assert.equal(server.fetches, fetchesBefore + 1, "the invalidated query was refetched");
  assert.deepEqual(done(queryClient.getQueryData(["todos"])), [false, true]);

  unsubscribe();
  stop();
  store.dispose();
});

const addTea = (todos = []) => [...todos, { id: "temp", title: "Tea", done: false }];
const titles = (todos) => todos?.map((todo) => todo.title);

test("TanStack Query: an update for a query that has not loaded waits for its data, and the query still loads", async () => {
  const server = createServer();
  // With a staleTime, a query that has data does not fetch when it mounts.
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000 } } });
  const store = createQueryCacheStore(queryClient);

  // As an outbox does after a reload, before the page has loaded the list.
  store.addLayer("todos", "queued", addTea);
  store.addLayer("todos", "strict", (todos) => todos.map((todo) => ({ ...todo, done: true })));
  assert.equal(queryClient.getQueryData(["todos"]), undefined, "a list of one is not shown as the list");
  assert.equal(store.pendingLayers("todos"), 2);

  const observer = new QueryObserver(queryClient, { queryKey: ["todos"], queryFn: server.fetch });
  const unsubscribe = observer.subscribe(() => {});
  await sleep(10);
  assert.equal(server.fetches, 1);
  assert.deepEqual(titles(observer.getCurrentResult().data), ["Oat milk", "Dentist", "Tea"]);
  assert.deepEqual(done(observer.getCurrentResult().data), [true, true, true]);

  store.removeLayer("todos", "strict");
  store.removeLayer("todos", "queued");
  assert.deepEqual(titles(queryClient.getQueryData(["todos"])), ["Oat milk", "Dentist"]);
  unsubscribe();
  store.dispose();
  queryClient.clear();
});

test("TanStack Query: a run that succeeds before the query loads leaves no partial data", async () => {
  const queryClient = new QueryClient();
  const store = createQueryCacheStore(queryClient);
  store.addLayer("todos", "run", addTea);
  assert.equal(
    store.commitLayer("todos", "run", (todos) => [...todos, { id: "extra" }]),
    true,
  );
  assert.equal(queryClient.getQueryData(["todos"]), undefined);
  assert.equal(store.pendingLayers("todos"), 0);
  store.dispose();
});

test("TanStack Query: queued updates show over a cache restored from disk", async () => {
  const saved = new QueryClient();
  saved.setQueryData(["todos"], createServer().todos);
  const state = dehydrate(saved);

  for (const mounted of [false, true]) {
    const queryClient = new QueryClient();
    const store = createQueryCacheStore(queryClient);
    store.addLayer("todos", "queued", addTea);
    // With a component already waiting for the query, the restored state is set on it.
    if (mounted) queryClient.getQueryCache().build(queryClient, { queryKey: ["todos"] });
    hydrate(queryClient, state);

    assert.deepEqual(titles(queryClient.getQueryData(["todos"])), ["Oat milk", "Dentist", "Tea"], `mounted: ${mounted}`);
    assert.deepEqual(titles(store.getConfirmed("todos")), ["Oat milk", "Dentist"]);
    store.dispose();
    queryClient.clear();
  }
  saved.clear();
});

test("TanStack Query: cancelling a refetch does not apply an update twice", async () => {
  const server = createServer();
  const queryClient = new QueryClient();
  const store = createQueryCacheStore(queryClient);
  await queryClient.fetchQuery({ queryKey: ["todos"], queryFn: server.fetch });
  store.addLayer("todos", "run", addTea);

  const refetch = queryClient.fetchQuery({ queryKey: ["todos"], queryFn: () => sleep(50).then(server.fetch) }).catch(() => {});
  await queryClient.cancelQueries({ queryKey: ["todos"] });
  await refetch;

  assert.deepEqual(titles(queryClient.getQueryData(["todos"])), ["Oat milk", "Dentist", "Tea"]);
  store.dispose();
  queryClient.clear();
});

test("SWR: an update for a key that has not loaded waits for its data", async () => {
  const store = createSwrStore();
  const cache = store.provider(new Map());
  const shown = [];
  store.connect(async (key, value) => {
    shown.push(value);
    cache.set(key, { ...cache.get(key), data: value });
  });

  store.addLayer("todos", "queued", addTea);
  assert.equal(store.get("todos"), undefined);
  assert.deepEqual(shown, []);

  cache.set("todos", { data: createServer().todos });
  assert.deepEqual(titles(store.get("todos")), ["Oat milk", "Dentist", "Tea"]);

  store.removeLayer("todos", "queued");
  assert.deepEqual(titles(store.get("todos")), ["Oat milk", "Dentist"]);

  store.addLayer("other", "run", addTea);
  assert.equal(store.commitLayer("other", "run"), true);
  assert.equal(store.get("other"), undefined);
});

async function render(element) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
  return {
    container,
    cleanup: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

test("SWR: an optimistic update shows in useSWR, survives a revalidation, and successful runs revalidate their keys", async () => {
  const server = createServer();
  const store = createSwrStore();
  const events = createMutationEventStore();
  const flow = toggleFlow(server, "todos");
  let revalidate;

  function Todos() {
    useSwrStore(store);
    const { data, mutate } = useSWR("todos", server.fetch, { revalidateOnFocus: false, dedupingInterval: 0 });
    revalidate = mutate;
    return React.createElement(
      "ul",
      null,
      (data ?? []).map((todo) => React.createElement("li", { key: todo.id }, `${todo.title}:${todo.done}`)),
    );
  }

  function Bridge() {
    const { mutate } = useSWRConfig();
    React.useEffect(() => revalidateOnSuccess(events, mutate), [mutate]);
    return null;
  }

  const view = await render(
    React.createElement(SWRConfig, { value: { provider: store.provider } }, React.createElement(Todos), React.createElement(Bridge)),
  );
  const text = () => view.container.textContent;

  try {
    await act(async () => {
      await sleep(10);
    });
    assert.equal(text(), "Oat milk:falseDentist:false");

    const release = server.hold();
    let running;
    await act(async () => {
      running = runFlow(flow, { id: "1", done: true }, { store, events });
      await sleep(0);
    });
    assert.equal(text(), "Oat milk:trueDentist:false", "shown at once");

    server.todos[1] = { ...server.todos[1], title: "Dentist at 10" };
    await act(async () => {
      await revalidate();
    });
    assert.equal(text(), "Oat milk:trueDentist at 10:false", "the revalidation lands under the update");
    assert.equal(store.pendingLayers("todos"), 1);

    const fetchesBefore = server.fetches;
    await act(async () => {
      release();
      await running;
      await sleep(10);
    });
    assert.equal(store.pendingLayers("todos"), 0);
    assert.equal(text(), "Oat milk:trueDentist at 10:false");
    assert.equal(server.fetches, fetchesBefore + 1, "revalidated after the run succeeded");
  } finally {
    await view.cleanup();
  }
});

// The ResourceStore contract of both adapters, without a run: what the app
// and the outbox call directly, for resources with and without layers.
async function checkStoreContract(store, { readCache, writeFromServer, name }) {
  // Without a layer: reads and writes go straight to the cache.
  store.register("todos", [{ id: "1", done: false }]);
  store.register("todos", [{ id: "ignored" }]);
  assert.deepEqual(store.get("todos"), [{ id: "1", done: false }], `${name}: register keeps a value already there`);
  assert.equal(store.has("todos"), true);
  assert.equal(store.has("nothing"), false);

  let calls = 0;
  const stop = store.subscribe("todos", () => {
    calls += 1;
  });
  assert.deepEqual(store.set("todos", [{ id: "1", done: true }]), [{ id: "1", done: true }]);
  assert.deepEqual(
    store.update("todos", (todos) => [...todos, { id: "2", done: false }]),
    [
      { id: "1", done: true },
      { id: "2", done: false },
    ],
  );
  await sleep(0);
  assert.deepEqual(
    readCache("todos"),
    [
      { id: "1", done: true },
      { id: "2", done: false },
    ],
    `${name}: set and update write the cache`,
  );
  assert.deepEqual(store.getConfirmed("todos"), store.get("todos"));
  assert.equal(store.pendingLayers("todos"), 0);
  assert.equal(calls > 0, true, `${name}: subscribers hear writes`);
  assert.equal(store.removeLayer("todos", "none"), false);
  assert.equal(store.commitLayer("todos", "none"), false);

  // A failing layer leaves the resource as it was, not tracked.
  assert.throws(
    () =>
      store.addLayer("todos", "bad", () => {
        throw new Error("apply failed");
      }),
    /apply failed/,
  );
  assert.equal(store.pendingLayers("todos"), 0);

  // With a layer: writes change the confirmed value and the layer stays on top.
  store.addLayer("todos", "run-1", (todos) => todos.map((todo) => ({ ...todo, done: !todo.done })));
  assert.equal(store.pendingLayers("todos"), 1);
  assert.deepEqual(store.get("todos"), [
    { id: "1", done: false },
    { id: "2", done: true },
  ]);
  store.set("todos", [{ id: "1", done: true }]);
  assert.deepEqual(store.getConfirmed("todos"), [{ id: "1", done: true }]);
  assert.deepEqual(store.get("todos"), [{ id: "1", done: false }]);
  store.update("todos", (todos) => [...todos, { id: "3", done: true }]);
  assert.deepEqual(store.getConfirmed("todos"), [
    { id: "1", done: true },
    { id: "3", done: true },
  ]);
  assert.deepEqual(store.get("todos"), [
    { id: "1", done: false },
    { id: "3", done: false },
  ]);
  assert.equal("todos" in store.snapshot(), true);

  // Fresh data from the server lands under the layer.
  await writeFromServer("todos", [{ id: "9", done: false }]);
  assert.deepEqual(store.getConfirmed("todos"), [{ id: "9", done: false }], `${name}: fresh data is the confirmed value`);
  assert.deepEqual(store.get("todos"), [{ id: "9", done: true }]);

  // A rollback takes the layer away and stops tracking.
  assert.equal(store.removeLayer("todos", "run-1"), true);
  assert.equal(store.pendingLayers("todos"), 0);
  assert.deepEqual(store.get("todos"), [{ id: "9", done: false }]);

  // A commit folds the layer in and reconciles it.
  store.addLayer("todos", "run-2", (todos) => [...todos, { id: "temp", done: false }]);
  assert.equal(
    store.commitLayer("todos", "run-2", (todos) => todos.map((todo) => (todo.id === "temp" ? { id: "10", done: false } : todo))),
    true,
  );
  assert.deepEqual(store.get("todos"), [
    { id: "9", done: false },
    { id: "10", done: false },
  ]);
  assert.equal(store.pendingLayers("todos"), 0);

  stop();
  const before = calls;
  store.set("todos", []);
  await sleep(0);
  assert.equal(calls, before, `${name}: an unsubscribed listener hears nothing`);
}

test("TanStack Query: the store reads and writes the cache, with and without layers", async () => {
  const queryClient = new QueryClient();
  const store = createQueryCacheStore(queryClient);
  try {
    await checkStoreContract(store, {
      name: "TanStack Query",
      readCache: (key) => queryClient.getQueryData([key]),
      // A fetch that succeeds, as a refetch would.
      writeFromServer: (key, data) => queryClient.fetchQuery({ queryKey: [key], queryFn: async () => data, staleTime: 0 }),
    });
    assert.deepEqual(queryClient.getQueryData(["todos"]), []);
  } finally {
    store.dispose();
  }
  // After dispose, fresh data no longer goes through the store.
  store.addLayer("todos", "late", (todos) => [...todos, { id: "x" }]);
  await queryClient.fetchQuery({ queryKey: ["todos"], queryFn: async () => [], staleTime: 0 });
  assert.deepEqual(queryClient.getQueryData(["todos"]), []);
  queryClient.clear();
});

test("SWR: the store reads and writes the cache, with and without layers, connected or not", async () => {
  const store = createSwrStore();
  const cache = store.provider(new Map());
  await checkStoreContract(store, {
    name: "SWR (not connected)",
    readCache: (key) => cache.get(key)?.data,
    // A revalidation: SWR writes the cache.
    writeFromServer: async (key, data) => cache.set(key, { ...cache.get(key), data }),
  });

  // Connected to an SWRConfig, writes go through its mutate.
  const calls = [];
  const disconnect = store.connect(async (key, value, options) => {
    calls.push({ key, value, options });
    cache.set(key, { ...cache.get(key), data: value });
    return value;
  });
  store.set("other", [1]);
  await sleep(0);
  assert.deepEqual(calls, [{ key: "other", value: [1], options: { revalidate: false } }]);
  assert.deepEqual(store.get("other"), [1]);
  disconnect();
  store.set("other", [2]);
  assert.equal(calls.length, 1, "a disconnected store writes the cache itself");
  assert.deepEqual(store.get("other"), [2]);

  // A failing mutate is reported, not thrown.
  const errors = [];
  const original = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  try {
    store.connect(async () => {
      throw new Error("mutate failed");
    });
    store.set("other", [3]);
    await sleep(0);
  } finally {
    console.error = original;
  }
  assert.equal(
    errors.some((line) => line.includes("SWR mutate failed")),
    true,
  );
});
