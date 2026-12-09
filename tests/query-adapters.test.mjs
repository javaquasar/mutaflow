// Flows on top of the cache an app already has: TanStack Query and SWR.
// Optimistic updates are layers over the cached data, a refetch lands under
// them, and successful runs refresh what they invalidated.
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";
import { QueryClient, QueryObserver } from "@tanstack/query-core";

import { createFlow, createMutationEventStore, runFlow } from "../packages/mutaflow/dist/index.js";
import { createQueryCacheStore, invalidateQueriesOnSuccess, queryKeyOf, queryTarget, tagQueryKey } from "../packages/mutaflow/dist/query.js";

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
    todos: [{ id: "1", title: "Oat milk", done: false }, { id: "2", title: "Dentist", done: false }],
    fetches: 0,
    gate: null,
    fetch: async () => {
      server.fetches += 1;
      return server.todos.map((todo) => ({ ...todo }));
    },
    hold() {
      let release;
      server.gate = new Promise((resolve) => { release = resolve; });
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
  const unsubscribe = observer.subscribe((result) => { if (result.data) seen.push(done(result.data)); });
  await sleep(10);
  const fetchesBefore = server.fetches;

  await runFlow(flow, { id: "2", done: true }, { store, events });
  await sleep(10);

  assert.ok(seen.some((value) => value[1] === true), "the observer got the optimistic data");
  assert.equal(server.fetches, fetchesBefore + 1, "the invalidated query was refetched");
  assert.deepEqual(done(queryClient.getQueryData(["todos"])), [false, true]);

  unsubscribe();
  stop();
  store.dispose();
});

async function render(element) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(element); });
  return { container, cleanup: async () => { await act(async () => root.unmount()); container.remove(); } };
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
    return React.createElement("ul", null, (data ?? []).map((todo) => React.createElement("li", { key: todo.id }, `${todo.title}:${todo.done}`)));
  }

  function Bridge() {
    const { mutate } = useSWRConfig();
    React.useEffect(() => revalidateOnSuccess(events, mutate), [mutate]);
    return null;
  }

  const view = await render(React.createElement(SWRConfig, { value: { provider: store.provider } },
    React.createElement(Todos), React.createElement(Bridge)));
  const text = () => view.container.textContent;

  try {
    await act(async () => { await sleep(10); });
    assert.equal(text(), "Oat milk:falseDentist:false");

    const release = server.hold();
    let running;
    await act(async () => { running = runFlow(flow, { id: "1", done: true }, { store, events }); await sleep(0); });
    assert.equal(text(), "Oat milk:trueDentist:false", "shown at once");

    server.todos[1] = { ...server.todos[1], title: "Dentist at 10" };
    await act(async () => { await revalidate(); });
    assert.equal(text(), "Oat milk:trueDentist at 10:false", "the revalidation lands under the update");
    assert.equal(store.pendingLayers("todos"), 1);

    const fetchesBefore = server.fetches;
    await act(async () => { release(); await running; await sleep(10); });
    assert.equal(store.pendingLayers("todos"), 0);
    assert.equal(text(), "Oat milk:trueDentist at 10:false");
    assert.equal(server.fetches, fetchesBefore + 1, "revalidated after the run succeeded");
  } finally {
    await view.cleanup();
  }
});
