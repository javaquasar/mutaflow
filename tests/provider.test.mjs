// <MutaflowProvider>: one place for the store, events, outbox and other
// settings of every hook below it.
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><body></body>");
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.FormData = dom.window.FormData;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement: h, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { createFlow, createMutationEventStore, createResourceStore, defineResource } = await import("../packages/mutaflow/dist/index.js");
const { createMemoryOutboxStorage, createMutationOutbox } = await import("../packages/mutaflow/dist/outbox.js");
const {
  MutaflowProvider,
  useFlow,
  useFlowForm,
  useFlowState,
  useMutationEvents,
  useMutationState,
  useOptimisticFlow,
  useOutbox,
  useResource,
} = await import("../packages/mutaflow/dist/react.js");

const count = defineResource("count");
const addFlow = (action, name = "add") => createFlow({ name, action, optimistic: { target: count, apply: (value, by) => value + by } });
const offline = async () => {
  throw new TypeError("Failed to fetch");
};

async function render(element) {
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(element));
  return { rerender: (next) => act(async () => root.render(next)), unmount: () => act(async () => root.unmount()) };
}

test("every hook takes its settings from the provider", async () => {
  const store = createResourceStore({ count: 1 });
  const events = createMutationEventStore();
  let calls = 0;
  const flow = addFlow(async () => {
    calls += 1;
    if (calls === 1) throw new Error("try again");
    return "saved";
  });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow] });
  let view;

  function App() {
    view = {
      add: useFlow(flow),
      count: useResource(count),
      state: useMutationState(flow),
      stage: useFlowState("add"),
      otherStage: useFlowState("other"),
      anyStage: useFlowState(),
      log: useMutationEvents(),
      outbox: useOutbox(),
    };
    return null;
  }

  const page = await render(h(MutaflowProvider, { store, events, outbox, retries: 1 }, h(App)));
  assert.equal(view.count, 1);
  assert.equal(view.stage, "idle");

  let run;
  await act(async () => {
    run = view.add.run(2);
  });
  const result = await act(() => run);
  assert.equal(result.status, "success");
  assert.equal(calls, 2, "retries come from the provider");
  assert.equal(view.count, 3);
  assert.equal(view.state.latest.status, "success");
  assert.deepEqual([view.stage, view.otherStage, view.anyStage], ["success", "idle", "success"]);
  assert.ok(view.log.length > 0);
  assert.equal(view.outbox.pending, 0);
  await page.unmount();
});

test("an option of the hook wins, also a falsy one, and `undefined` means the provider's", async () => {
  const shared = { store: createResourceStore({ count: 1 }), events: createMutationEventStore() };
  const own = { store: createResourceStore({ count: 10 }), events: createMutationEventStore() };
  let calls = 0;
  const flow = addFlow(async () => {
    calls += 1;
    throw new Error("no");
  });
  let view;

  function App() {
    view = {
      own: useFlow(flow, { ...own, retries: 0 }),
      inherits: useFlow(flow, { store: undefined, retries: undefined }),
      count: useResource(count, own.store),
      stage: useFlowState(own.events, "add"),
      state: useMutationState(flow, { events: own.events }),
    };
    return null;
  }

  const page = await render(h(MutaflowProvider, { ...shared, retries: 2 }, h(App)));
  await act(() => view.own.run(1));
  assert.equal(calls, 1);
  assert.equal(shared.events.getEvents().length, 0);
  assert.equal(view.count, 10);
  assert.equal(view.state.latest.status, "error");
  assert.notEqual(view.stage, "idle");

  await act(() => view.inherits.run(1));
  assert.equal(calls, 4);
  assert.ok(shared.events.getEvents().length > 0);
  await page.unmount();
});

test("the outbox of the provider keeps only the runs of its own flows", async () => {
  const known = addFlow(offline, "known");
  const unknown = addFlow(offline, "unknown");
  const store = createResourceStore({ count: 0 });
  const storage = createMemoryOutboxStorage();
  const outbox = createMutationOutbox({ storage, flows: [known], store });
  let view;

  function App() {
    view = {
      known: useFlow(known),
      unknown: useFlow(unknown),
      optimistic: useOptimisticFlow(unknown, 5),
      explicit: useFlow(unknown, { outbox }),
      waiting: useOutbox(),
    };
    return null;
  }

  const page = await render(h(MutaflowProvider, { store, outbox }, h(App)));
  const run = (name, by) => act(() => view[name].run(by));

  // It could never send these again: they fail at once, instead of waiting for nothing.
  for (const name of ["unknown", "optimistic"]) {
    const result = await run(name, 1);
    assert.equal(result.status, "error");
    assert.ok(!result.queued, name);
  }
  assert.equal(store.get(count), 0);
  assert.equal(view.waiting.pending, 0);

  assert.equal((await run("known", 1)).queued, true);
  assert.equal(store.get(count), 1);
  assert.equal(view.waiting.pending, 1);
  // Passed by hand, it is used as before.
  assert.equal((await run("explicit", 1)).queued, true);
  await page.unmount();
});

test("useOptimisticFlow and useFlowForm use the provider's refresh and outbox, and never its store", async () => {
  const store = createResourceStore({ count: 100 });
  const refreshed = [];
  const flow = addFlow(async (by) => by);
  const queued = addFlow(offline, "queued");
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [queued] });
  let view;

  function App() {
    const [server, setServer] = useState(1);
    view = {
      setServer,
      add: useOptimisticFlow(flow, server),
      form: useFlowForm(flow, { state: server, parse: (formData) => Number(formData.get("by")) }),
      queued: useOptimisticFlow(queued, server),
      own: useOptimisticFlow(flow, server, { refresh: () => refreshed.push("own") }),
    };
    return h("form", { action: view.form.action }, h("input", { name: "by", defaultValue: "4" }));
  }

  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      h(
        MutaflowProvider,
        {
          store,
          outbox,
          refresh: () => {
            refreshed.push("shared");
            view.setServer((value) => value + 1);
          },
        },
        h(App),
      ),
    ),
  );
  await act(() => view.add.run(1));
  assert.deepEqual(refreshed, ["shared"]);
  assert.equal(view.add.state, 2);
  await act(async () => host.querySelector("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })));
  assert.deepEqual(refreshed, ["shared", "shared"]);
  await act(() => view.own.run(1));
  assert.deepEqual(refreshed, ["shared", "shared", "own"]);

  await act(() => view.queued.run(7));
  assert.equal(view.queued.state, 10, "kept on screen by the outbox");
  assert.equal(store.get(count), 100);
  await act(async () => root.unmount());
});

test("a provider inside another changes only what it names", async () => {
  const store = createResourceStore({ count: 1 });
  const outer = createMutationEventStore();
  const inner = createMutationEventStore();
  const flow = addFlow(async () => "saved");
  let view;

  function App() {
    view = { add: useFlow(flow), count: useResource(count) };
    return null;
  }

  const page = await render(h(MutaflowProvider, { store, events: outer }, h(MutaflowProvider, { events: inner }, h(App))));
  await act(() => view.add.run(1));
  assert.equal(view.count, 2);
  assert.equal(outer.getEvents().length, 0);
  assert.ok(inner.getEvents().length > 0);
  await page.unmount();
});

test("components below do not render again when the provider renders with the same settings", async () => {
  const store = createResourceStore({ count: 1 });
  let renders = 0;
  function Count() {
    renders += 1;
    return useResource(count);
  }
  const child = h(Count);
  const page = await render(h(MutaflowProvider, { store }, child));
  await page.rerender(h(MutaflowProvider, { store }, child));
  assert.equal(renders, 1);
  await page.rerender(h(MutaflowProvider, { store: createResourceStore({ count: 2 }) }, child));
  assert.equal(renders, 2);
  await page.unmount();
});

test("cancelOnUnmount of the provider applies to every hook, and a hook can turn it off", async () => {
  const signals = {};
  const flow = createFlow({
    name: "wait",
    action: (input, { signal }) => {
      signals[input] = signal;
      return new Promise((resolve) => signal.addEventListener("abort", resolve));
    },
  });
  let view;
  function App() {
    view = { shared: useFlow(flow), own: useFlow(flow, { cancelOnUnmount: false }) };
    return null;
  }
  const page = await render(h(MutaflowProvider, { cancelOnUnmount: true }, h(App)));
  await act(async () => {
    void view.shared.run("shared");
    void view.own.run("own");
  });
  await page.unmount();
  assert.deepEqual([signals.shared.aborted, signals.own.aborted], [true, false]);
});

test("without a provider the hooks say what is missing, and it renders on the server", () => {
  const read = (hook) => () => renderToString(h(() => String(hook())));
  assert.throws(
    read(() => useResource(count)),
    /useResource: pass `store`, or render the component inside <MutaflowProvider store={store}>/,
  );
  assert.throws(
    read(() => useFlowState("add")),
    /useFlowState: pass `events`/,
  );
  assert.throws(
    read(() => useMutationState(addFlow(offline))),
    /useMutationState: pass `events`/,
  );
  assert.throws(read(useMutationEvents), /useMutationEvents: pass `events`/);
  assert.throws(read(useOutbox), /useOutbox: pass `outbox`/);

  const store = createResourceStore({ count: 7 });
  assert.equal(
    renderToString(
      h(
        MutaflowProvider,
        { store },
        h(() => useResource(count)),
      ),
    ),
    "7",
  );
});
