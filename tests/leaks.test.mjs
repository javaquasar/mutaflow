// Long sessions: thousands of runs, components mounting and unmounting, tabs
// opening and closing. After each, the heap is back where it was, give or take
// a little, and no subscription, timer, channel or lock is left behind.
//
// Heap growth is measured after a warm-up (caches, JIT, the event log filling
// up to its limit), with garbage collection forced before each reading. The
// first test checks that the measurement does see a small leak.
import test, { describe } from "node:test";
import assert from "node:assert/strict";
import v8 from "node:v8";
import vm from "node:vm";

v8.setFlagsFromString("--expose-gc");
const gc = vm.runInNewContext("gc");

const React = (await import("react")).default;
const { act } = await import("react");
const { JSDOM } = await import("jsdom");
const { createFlow, createMutationEventStore, createResourceStore, defineResource, runFlow, optimistic } =
  await import("../packages/mutaflow/dist/index.js");
const hooks = await import("../packages/mutaflow/dist/react.js");
const { createMemoryOutboxStorage, createMutationOutbox } = await import("../packages/mutaflow/dist/outbox.js");
const { createTabSync } = await import("../packages/mutaflow/dist/tabs.js");
const { createInvalidationHub } = await import("../packages/mutaflow/dist/realtime.js");
const { MutaflowDevtools } = await import("../packages/devtools/dist/index.js");

const h = React.createElement;
const BUDGET = 1024 * 1024; // 1 MB over 10 000 rounds: about 100 bytes a round.
const ROUNDS = 10_000;
// On Node 22 the heap grows by 1 to 2.5 MB over the first few thousand mounts,
// then stays flat or shrinks. Plain React without mutaflow does the same there,
// so it is no leak, but 1 000 mounts end within that growth.
const REACT_BUDGET = Number(process.versions.node.split(".")[0]) < 24 ? 3 * BUDGET : BUDGET;

async function settle() {
  // A timer tick between collections lets pending promise callbacks finish first.
  for (let pass = 0; pass < 4; pass += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
    gc();
  }
}

/** How much the heap grew over `rounds` calls of `step`, after `warmup` calls. */
async function heapGrowth(step, { warmup = 2000, rounds = ROUNDS } = {}) {
  for (let index = 0; index < warmup; index += 1) await step(index);
  await settle();
  const before = process.memoryUsage().heapUsed;
  for (let index = 0; index < rounds; index += 1) await step(warmup + index);
  await settle();
  return process.memoryUsage().heapUsed - before;
}

const kb = (bytes) => `${Math.round(bytes / 1024)} kB`;

/** Timers, sockets, channels: what keeps a Node process alive, by type. */
function activeResources() {
  const counts = {};
  for (const type of process.getActiveResourcesInfo()) counts[type] = (counts[type] ?? 0) + 1;
  return counts;
}

/** Counts the live subscriptions of an object with a `subscribe` method. */
function countSubscriptions(target) {
  const original = target.subscribe.bind(target);
  const counter = { live: 0, peak: 0 };
  target.subscribe = (...args) => {
    counter.live += 1;
    counter.peak = Math.max(counter.peak, counter.live);
    const stop = original(...args);
    let stopped = false;
    return () => {
      if (!stopped) counter.live -= 1;
      stopped = true;
      stop();
    };
  };
  return counter;
}

const todosKey = defineResource("todos");

test("the measurement sees a leak of 100 bytes a round", async () => {
  const kept = [];
  const growth = await heapGrowth(() => {
    kept.push({ id: kept.length, padding: "x".repeat(60) });
  });
  assert.ok(growth > BUDGET, `a leak should show, grew ${kb(growth)}`);
});

describe("runs", () => {
  test("10 000 runs that succeed, with events, a resource store and an optimistic update", async () => {
    const events = createMutationEventStore();
    const store = createResourceStore();
    store.set(todosKey, [{ id: "1", done: false }]);
    const toggle = createFlow({
      name: "toggle",
      action: async (input) => ({ id: input.id, done: input.done }),
      optimistic: optimistic.update({
        target: todosKey,
        match: (todo, input) => todo.id === input.id,
        update: (todo, input) => ({ ...todo, done: input.done }),
      }),
    });

    const growth = await heapGrowth((index) => runFlow(toggle, { id: "1", done: index % 2 === 1 }, { events, store }));
    assert.ok(growth < BUDGET, `grew ${kb(growth)}`);
    assert.deepEqual(store.get(todosKey), [{ id: "1", done: true }], "the last run's change is in the store");
    assert.equal(store.pendingLayers(todosKey), 0, "no optimistic layer left");
  });

  test("10 000 runs that fail and roll back, with retries", async () => {
    const events = createMutationEventStore();
    const store = createResourceStore();
    store.set(todosKey, [{ id: "1", done: false }]);
    const toggle = createFlow({
      name: "toggle",
      action: async () => {
        throw new Error("offline");
      },
      optimistic: optimistic.update({
        target: todosKey,
        match: (todo, input) => todo.id === input.id,
        update: (todo, input) => ({ ...todo, done: input.done }),
      }),
    });

    const growth = await heapGrowth(() => runFlow(toggle, { id: "1", done: true }, { events, store, retries: 1 }));
    assert.ok(growth < BUDGET, `grew ${kb(growth)}`);
    assert.deepEqual(store.get(todosKey), [{ id: "1", done: false }], "every run rolled back");
    assert.equal(store.pendingLayers(todosKey), 0, "no optimistic layer left");
  });

  test("10 000 runs cancelled mid-flight leave no listener on their signal and no timer", async () => {
    const events = createMutationEventStore();
    const before = activeResources();
    const save = createFlow({
      name: "save",
      action: (_input, { signal }) =>
        new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })),
    });

    const growth = await heapGrowth(async () => {
      const controller = new AbortController();
      const running = runFlow(save, {}, { events, signal: controller.signal, timeout: 60_000 });
      controller.abort();
      await running;
    });
    assert.ok(growth < BUDGET, `grew ${kb(growth)}`);
    assert.deepEqual(activeResources(), before, "no timeout left running");
  });

  test("the inputs and results of finished runs are not kept", async () => {
    const events = createMutationEventStore({ limit: 0 });
    const store = createResourceStore();
    const flow = createFlow({ name: "save", action: async (input) => ({ echo: input }) });
    const refs = [];
    // In a function of its own, so that no variable of this test holds the last ones.
    const runOnce = async (index) => {
      const input = { index, payload: new Array(100).fill(index) };
      const result = await runFlow(flow, input, { events, store });
      refs.push(new WeakRef(input), new WeakRef(result));
    };

    for (let index = 0; index < 1000; index += 1) await runOnce(index);
    await settle();

    // V8 may keep a few of the last runs for a while: a value left on the stack
    // or in a promise that is not collected yet (Node 26 and older React
    // setups do, now and then). That is bounded. A leak keeps every run, so of
    // 1 000 runs nearly all would still be alive.
    const kept = refs.filter((ref) => ref.deref() !== undefined).length / 2;
    assert.ok(kept <= 5, `${kept} of 1000 runs still hold their input or result`);
  });
});

describe("React", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
  const globals = ["window", "document", "HTMLElement", "Node", "navigator", "localStorage", "MutationObserver"];
  let createRoot;

  test("1 000 mounts and unmounts of every hook and the devtools leave no subscription and no memory behind", async () => {
    for (const name of globals) Object.defineProperty(globalThis, name, { value: dom.window[name], configurable: true, writable: true });
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    ({ createRoot } = await import("react-dom/client"));

    const events = createMutationEventStore();
    const store = createResourceStore();
    store.set(todosKey, [{ id: "1", done: false }]);
    const toggle = createFlow({ name: "toggle", action: async (input) => input });
    const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [toggle], events });
    const eventSubscriptions = countSubscriptions(events);
    const storeSubscriptions = countSubscriptions(store);
    const outboxSubscriptions = countSubscriptions(outbox);

    function App() {
      const save = hooks.useFlow(toggle, { events, store });
      const optimisticTodos = hooks.useOptimisticFlow(toggle, [{ id: "1", done: false }], { events });
      const todos = hooks.useResource(todosKey, store);
      const state = hooks.useMutationState(toggle, { events });
      const stage = hooks.useFlowState(events, "toggle");
      const log = hooks.useMutationEvents(events);
      const { pending } = hooks.useOutbox(outbox);
      return h(
        "div",
        null,
        h("p", null, `${save.stage}|${optimisticTodos.state.length}|${todos?.length}|${state.pending}|${stage}|${log.length}|${pending}`),
        h(MutaflowDevtools, { store: events, outbox, storageKey: null }),
      );
    }

    const container = document.createElement("div");
    document.body.append(container);
    const mountOnce = async (index) => {
      const root = createRoot(container);
      await act(async () => root.render(h(App)));
      if (index % 10 === 0) {
        // Some mounts run a flow, so the hooks have state to drop.
        await act(async () => runFlow(toggle, { id: "1", done: true }, { events, store }));
      }
      await act(async () => root.unmount());
    };

    const growth = await heapGrowth(mountOnce, { warmup: 200, rounds: 1000 });
    container.remove();

    // While mounted, the hooks and the devtools did subscribe.
    assert.ok(eventSubscriptions.peak > 0 && storeSubscriptions.peak > 0 && outboxSubscriptions.peak > 0);
    assert.equal(eventSubscriptions.live, 0, "event store subscriptions left");
    assert.equal(storeSubscriptions.live, 0, "resource store subscriptions left");
    assert.equal(outboxSubscriptions.live, 0, "outbox subscriptions left");
    assert.ok(growth < REACT_BUDGET, `grew ${kb(growth)}`);
  });
});

describe("outbox, tabs and the invalidation hub", () => {
  test("2 000 mutations sent offline, kept in the outbox and flushed: storage empty, no timer left, memory flat", async () => {
    const events = createMutationEventStore();
    const storage = createMemoryOutboxStorage();
    let online = false;
    const save = createFlow({
      name: "save",
      action: async (input) => {
        if (!online) throw new TypeError("fetch failed");
        return input;
      },
    });
    const outbox = createMutationOutbox({ storage, flows: [save], events });
    const before = activeResources();

    const growth = await heapGrowth(
      async (index) => {
        online = false;
        await runFlow(save, { index }, { outbox, events });
        if (index === 0) assert.equal(storage.size(), 1, "the failed run waits in the outbox");
        online = true;
        await outbox.flush({ force: true });
      },
      { warmup: 500, rounds: 2000 },
    );

    assert.equal(storage.size(), 0);
    assert.deepEqual(activeResources(), before);
    assert.ok(growth < BUDGET, `grew ${kb(growth)}`);
  });

  test("500 tabs opened and closed: no channel, lock or memory left", async () => {
    const events = createMutationEventStore();
    const before = activeResources();
    const channel = `leaks-${process.pid}`;
    const other = createTabSync({ events: createMutationEventStore(), channel, tabId: "other", locks: false });

    const growth = await heapGrowth(
      async (index) => {
        const sync = createTabSync({ events, channel, tabId: `tab-${index}`, locks: false });
        await new Promise((resolve) => setImmediate(resolve));
        sync.close();
      },
      { warmup: 100, rounds: 500 },
    );
    other.close();
    await settle();

    assert.deepEqual(activeResources(), before);
    assert.ok(growth < BUDGET, `grew ${kb(growth)}`);
  });

  test("5 000 browsers that open the invalidation stream and leave", async () => {
    const hub = createInvalidationHub();
    const listeners = countSubscriptions(hub);

    const growth = await heapGrowth(
      async (index) => {
        const controller = new AbortController();
        const response = hub.sseResponse(new Request("http://app.test/api/invalidations", { signal: controller.signal }));
        const reader = response.body.getReader();
        if (index % 2 === 0) await hub.publish({ action: "rename", invalidations: [{ kind: "tag", value: "todos" }] });
        await reader.read();
        controller.abort();
        await reader.cancel().catch(() => {});
      },
      { warmup: 500, rounds: 5000 },
    );
    hub.close();

    assert.ok(listeners.peak > 0, "the streams subscribe to the hub");
    assert.equal(listeners.live, 0, `${listeners.live} streams still subscribed`);
    assert.ok(growth < BUDGET, `grew ${kb(growth)}`);
  });
});
