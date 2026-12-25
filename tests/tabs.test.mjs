// Cross-tab coordination. Node has BroadcastChannel and (since 24.5) the Web Locks API, so
// two "tabs" here are two event stores (and two flow definitions with the
// same name, as two pages would load) in one process.
import test from "node:test";
import assert from "node:assert/strict";

import "./helpers/web-locks.mjs";
import {
  createFlow,
  createMutationEventStore,
  getMutationState,
  isMutationSkippedError,
  runFlow,
} from "../packages/mutaflow/dist/index.js";
import { createTabSync } from "../packages/mutaflow/dist/tabs.js";

let channelCount = 0;
const uniqueChannel = () => `mutaflow-test-${process.pid}-${(channelCount += 1)}`;

async function waitFor(check, what) {
  const deadline = Date.now() + 2_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
}

/** Two tabs sharing a channel; closes their channels after the test. */
function openTabs(t, count = 2, options = {}) {
  const channel = uniqueChannel();
  const tabs = Array.from({ length: count }, (_, index) => {
    const recorded = [];
    const events = createMutationEventStore({ sinks: [(event) => recorded.push(event)] });
    const sync = createTabSync({ events, channel, tabId: `tab-${index}`, ...options });
    return { events, sync, recorded };
  });
  t.after(() => tabs.forEach((tab) => tab.sync.close()));
  return tabs;
}

test("a run in one tab is pending, then settled, in the other tab's mutation state", async (t) => {
  const [a, b] = openTabs(t);
  const gate = deferred();
  const flow = createFlow({
    name: "payOrder",
    action: async (input) => {
      await gate.promise;
      return { paid: input.orderId };
    },
  });

  const run = runFlow(flow, { orderId: "o1" }, { events: a.events });

  await waitFor(() => getMutationState(b.events.getEvents(), flow).pending, "the run to show in tab b");
  const [remote] = getMutationState(b.events.getEvents(), flow).pendingRuns;
  assert.equal(remote.origin, "tab-0");
  assert.deepEqual(remote.input, { orderId: "o1" });

  gate.resolve();
  await run;
  await waitFor(() => getMutationState(b.events.getEvents(), flow).latest?.status === "success", "the result in tab b");
  assert.deepEqual(getMutationState(b.events.getEvents(), flow).latest.result, { paid: "o1" });
});

test("events of another tab skip this tab's sinks and are not sent back", async (t) => {
  const [a, b] = openTabs(t);
  const flow = createFlow({ name: "save", action: async () => "ok" });

  await runFlow(flow, {}, { events: a.events });
  await waitFor(() => b.events.getEvents().some((event) => event.type === "flow:success"), "the events in tab b");
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.equal(b.recorded.length, 0, "tab b's sinks do not report tab a's run");
  assert.ok(
    a.events.getEvents().every((event) => !event.origin),
    "tab a gets none of its events back",
  );
  assert.equal(a.events.getEvents().length, a.recorded.length);
});

test("a tab opened later learns the runs already in flight", async (t) => {
  const channel = uniqueChannel();
  const a = { events: createMutationEventStore() };
  a.sync = createTabSync({ events: a.events, channel, tabId: "first" });
  t.after(() => a.sync.close());
  const gate = deferred();
  const flow = createFlow({ name: "upload", action: async () => gate.promise });
  const run = runFlow(flow, {}, { events: a.events });

  const late = createMutationEventStore();
  const lateSync = createTabSync({ events: late, channel, tabId: "late" });
  t.after(() => lateSync.close());

  await waitFor(() => getMutationState(late.getEvents(), flow).pending, "the run in the late tab");
  gate.resolve();
  await run;
});

test("the runs in flight of a closed tab end as cancelled in the others", async (t) => {
  const [a, b] = openTabs(t);
  const flow = createFlow({ name: "save", action: () => new Promise(() => {}) });
  void runFlow(flow, {}, { events: a.events });

  await waitFor(() => getMutationState(b.events.getEvents(), flow).pending, "the run in tab b");
  a.sync.close();
  await waitFor(() => !getMutationState(b.events.getEvents(), flow).pending, "the run to end in tab b");

  const { latest } = getMutationState(b.events.getEvents(), flow);
  assert.equal(latest.status, "cancelled");
  assert.equal(latest.error.name, "TabClosedError");
});

test("errors keep their meaning across tabs: a skipped run is not the latest run", async (t) => {
  const [a, b] = openTabs(t);
  const gate = deferred();
  const flow = createFlow({
    name: "pay",
    concurrency: { mode: "drop", key: (input) => input.orderId },
    action: async () => {
      await gate.promise;
      return "paid";
    },
  });

  const first = runFlow(flow, { orderId: "o1" }, { events: a.events });
  const skipped = await runFlow(flow, { orderId: "o1" }, { events: a.events });
  assert.ok(isMutationSkippedError(skipped.error));

  await waitFor(() => b.events.getEvents().some((event) => event.type === "flow:cancelled"), "the skipped run in tab b");
  const cancelled = b.events.getEvents().find((event) => event.type === "flow:cancelled");
  assert.ok(isMutationSkippedError(cancelled.error), "revived as MutationSkippedError");

  gate.resolve();
  await first;
  await waitFor(() => getMutationState(b.events.getEvents(), flow).latest?.status === "success", "the payment in tab b");
});

/** The same flow as two tabs would load it: two definitions, one name, separate schedulers. */
function payFlowPerTab(mode, action) {
  const define = () =>
    createFlow({
      name: `pay-${mode}-${(channelCount += 1)}`,
      concurrency: { mode, key: (input) => input.orderId, tabs: true },
      action,
    });
  const tabA = define();
  const tabB = { ...tabA, config: { ...tabA.config } };
  return [tabA, tabB];
}

test("with tabs: true, a payment in flight in one tab drops the click in another", async () => {
  const gate = deferred();
  let charges = 0;
  const [inTabA, inTabB] = payFlowPerTab("drop", async () => {
    charges += 1;
    await gate.promise;
    return "paid";
  });

  const first = runFlow(inTabA, { orderId: "o1" }, {});
  await new Promise((resolve) => setTimeout(resolve, 10));
  const second = await runFlow(inTabB, { orderId: "o1" }, {});

  assert.equal(second.status, "cancelled");
  assert.ok(isMutationSkippedError(second.error));
  assert.equal(second.error.reason, "busy");

  // Another order is not blocked.
  const other = runFlow(inTabB, { orderId: "o2" }, {});
  gate.resolve();
  assert.equal((await first).status, "success");
  assert.equal((await other).status, "success");
  assert.equal(charges, 2);

  // Once the first payment settled, the key is free again.
  assert.equal((await runFlow(inTabB, { orderId: "o1" }, {})).status, "success");
});

test("with tabs: true, queued runs of two tabs take turns", async () => {
  const order = [];
  const gates = [deferred(), deferred()];
  let call = 0;
  const [inTabA, inTabB] = payFlowPerTab("queue", async (input) => {
    const index = call++;
    order.push(`start ${input.tab}`);
    await gates[index].promise;
    order.push(`end ${input.tab}`);
  });

  const a = runFlow(inTabA, { orderId: "o1", tab: "a" }, {});
  await new Promise((resolve) => setTimeout(resolve, 10));
  const b = runFlow(inTabB, { orderId: "o1", tab: "b" }, {});
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.deepEqual(order, ["start a"], "tab b waits for tab a");
  gates[0].resolve();
  await a;
  await waitFor(() => order.length === 3, "tab b to start");
  gates[1].resolve();
  await b;

  assert.deepEqual(order, ["start a", "end a", "start b", "end b"]);
});

test("a run waiting for another tab can be cancelled, and gives the lock back", async () => {
  const gate = deferred();
  const [inTabA, inTabB] = payFlowPerTab("queue", async () => gate.promise);
  const controller = new AbortController();

  const a = runFlow(inTabA, { orderId: "o1" }, {});
  await new Promise((resolve) => setTimeout(resolve, 10));
  const b = runFlow(inTabB, { orderId: "o1" }, { signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 10));
  controller.abort();

  assert.equal((await b).status, "cancelled");
  gate.resolve();
  await a;
  assert.equal((await runFlow(inTabB, { orderId: "o1" }, {})).status, "success");
});

test("tabs takes a lock manager of its own", async () => {
  const requested = [];
  const locks = {
    request(name, options, callback) {
      requested.push([name, Boolean(options.ifAvailable)]);
      return Promise.resolve(callback({ name }));
    },
  };
  const flow = createFlow({
    name: "save",
    concurrency: { mode: "drop", key: () => "k", tabs: { locks } },
    action: async () => "ok",
  });

  assert.equal((await runFlow(flow, {}, {})).status, "success");
  assert.deepEqual(requested, [["mutaflow:save:k", true]]);
});

test("a tab gets an id of its own, ignores stray messages, and passes on only its own runs", async (t) => {
  const channel = uniqueChannel();
  const hang = () => new Promise(() => {});
  const flow = createFlow({ name: "save", action: hang });

  // An event from before the sync started is not sent to the other tabs.
  const a = createMutationEventStore();
  await runFlow(createFlow({ name: "early", action: async () => "ok" }), {}, { events: a });
  const syncA = createTabSync({ events: a, channel });
  t.after(() => syncA.close());
  void runFlow(flow, { from: "a" }, { events: a });

  const b = createMutationEventStore();
  const syncB = createTabSync({ events: b, channel });
  t.after(() => syncB.close());
  void runFlow(flow, { from: "b" }, { events: b });
  await waitFor(() => getMutationState(b.getEvents(), flow).pendingRuns.length === 2, "tab b to know both runs");
  assert.equal(
    b.getEvents().some((event) => event.flowName === "early"),
    false,
  );
  const [origin] = getMutationState(b.getEvents(), flow)
    .pendingRuns.filter((run) => run.origin)
    .map((run) => run.origin);
  assert.match(origin, /^tab_[a-z0-9]+$/, "a tab without a tabId gets a random one");

  // Stray messages on the channel change nothing.
  const stray = new BroadcastChannel(channel);
  t.after(() => stray.close());
  stray.postMessage("hello");
  stray.postMessage({ type: "event", tabId: "nobody" });
  stray.postMessage({ type: "event", tabId: "nobody", event: { type: "flow:start" } });
  stray.postMessage({ type: "shout", tabId: "nobody" });
  stray.postMessage(null);

  // A third tab hears each run once, from the tab that runs it: tab b does
  // not pass on the run of tab a it only knows about.
  const c = createMutationEventStore();
  const syncC = createTabSync({ events: c, channel, tabId: "c" });
  t.after(() => syncC.close());
  await waitFor(() => getMutationState(c.getEvents(), flow).pendingRuns.length === 2, "tab c to learn both runs");
  await new Promise((resolve) => setTimeout(resolve, 30));
  const starts = c.getEvents().filter((event) => event.type === "flow:start");
  assert.equal(starts.length, 2);
  assert.deepEqual(starts.map((event) => event.input.from).sort(), ["a", "b"]);

  // Tab b closes: only its run ends in tab c; tab a's run goes on.
  syncB.close();
  await waitFor(() => getMutationState(c.getEvents(), flow).pendingRuns.length === 1, "tab b's run to end in tab c");
  assert.equal(getMutationState(c.getEvents(), flow).pendingRuns[0].input.from, "a");
});

test("a tab that ends without saying bye (crashed, discarded, its pagehide cut short) still has its runs ended, through its Web Lock", async (t) => {
  const channel = uniqueChannel();
  const quiet = createMutationEventStore();
  // The tab's "bye" never reaches the others.
  const quietSync = createTabSync({
    events: quiet,
    channel,
    tabId: "quiet",
    createChannel: (name) => {
      const real = new BroadcastChannel(name);
      return {
        postMessage: (message) => message.type !== "bye" && real.postMessage(message),
        addEventListener: (type, listener) => real.addEventListener(type, listener),
        removeEventListener: (type, listener) => real.removeEventListener(type, listener),
        close: () => real.close(),
      };
    },
  });
  const other = createMutationEventStore();
  const otherSync = createTabSync({ events: other, channel, tabId: "other" });
  t.after(() => otherSync.close());

  const gate = deferred();
  const flow = createFlow({ name: "save", action: () => gate.promise });
  void runFlow(flow, {}, { events: quiet, flowId: "f-quiet" });
  await waitFor(() => other.getEvents().some((event) => event.flowId === "f-quiet"), "the run in the other tab");

  quietSync.close(); // the lock goes; the bye is lost
  await waitFor(() => other.getEvents().at(-1)?.type === "flow:cancelled", "the run ended by the lock");
  assert.equal(other.getEvents().at(-1).error.name, "TabClosedError");
  gate.resolve();
});

test("with locks: false, only bye ends the runs of another tab", async (t) => {
  const tabs = openTabs(t, 2, { locks: false });
  const gate = deferred();
  void runFlow(createFlow({ name: "save", action: () => gate.promise }), {}, { events: tabs[0].events, flowId: "f-1" });
  await waitFor(() => tabs[1].events.getEvents().some((event) => event.flowId === "f-1"), "the run in the other tab");
  tabs[0].sync.close();
  await waitFor(() => tabs[1].events.getEvents().at(-1)?.type === "flow:cancelled", "the run ended by bye");
  gate.resolve();
});

test("each malformed message is ignored; a well-formed one is taken", async (t) => {
  const channel = uniqueChannel();
  const events = createMutationEventStore();
  const sync = createTabSync({ events, channel, tabId: "me", locks: false });
  t.after(() => sync.close());
  const stray = new BroadcastChannel(channel);
  t.after(() => stray.close());
  const event = { type: "flow:start", flowId: "f-1", flowName: "save", stage: "start", timestamp: 1 };
  for (const message of [
    { type: "event", tabId: 7, event },
    { type: "event", event },
    { type: "event", tabId: "x", event: null },
    { type: "event", tabId: "x", event: "flow:start" },
    { type: "event", tabId: "x", event: { ...event, type: 1 } },
    { type: "event", tabId: "x", event: { ...event, flowId: 1 } },
    { type: "event", tabId: "x", event: { ...event, flowName: undefined } },
    { type: "shout", tabId: "x", event },
    { type: "event", tabId: "me", event }, // its own id: an echo
  ]) {
    stray.postMessage(message);
  }
  stray.postMessage({ type: "event", tabId: "x", event: { ...event, flowId: "f-ok" } });
  await waitFor(() => events.getEvents().length > 0, "the well-formed message");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(
    events.getEvents().map((item) => [item.flowId, item.origin]),
    [["f-ok", "x"]],
  );
});

test("another tab's run carries its input and result, and its error as an Error", async (t) => {
  const [a, b] = openTabs(t, 2, { locks: false });
  await runFlow(
    createFlow({ name: "save", action: async (input) => ({ saved: input.title }) }),
    { title: "Milk" },
    { events: a.events, flowId: "f-ok" },
  );
  await runFlow(
    createFlow({
      name: "save",
      action: async () => {
        throw new RangeError("too long");
      },
    }),
    { title: "x".repeat(5) },
    { events: a.events, flowId: "f-bad" },
  );
  await waitFor(() => b.events.getEvents().filter((event) => event.type === "flow:error").length === 1, "the error in tab b");
  const remote = b.events.getEvents();
  assert.deepEqual(remote.find((event) => event.flowId === "f-ok" && event.type === "flow:start").input, { title: "Milk" });
  assert.deepEqual(remote.find((event) => event.type === "flow:success").result, { saved: "Milk" });
  const failed = remote.find((event) => event.type === "flow:error");
  assert.ok(failed.error instanceof Error);
  assert.equal(failed.error.message, "too long");
  assert.equal(
    remote.filter((event) => event.type !== "flow:error").some((event) => "error" in event && event.error !== undefined),
    false,
    "events without an error get none",
  );
});

test("a closed tab says bye once, ends its runs once in the others, and no longer shares", async (t) => {
  const channel = uniqueChannel();
  const posted = [];
  const quiet = createMutationEventStore();
  const quietSync = createTabSync({
    events: quiet,
    channel,
    tabId: "closing",
    locks: false,
    createChannel: (name) => {
      const real = new BroadcastChannel(name);
      return {
        postMessage: (message) => {
          posted.push(message.type);
          real.postMessage(message);
        },
        addEventListener: (type, listener) => real.addEventListener(type, listener),
        removeEventListener: (type, listener) => real.removeEventListener(type, listener),
        close: () => real.close(),
      };
    },
  });
  const other = createMutationEventStore();
  const otherSync = createTabSync({ events: other, channel, tabId: "other", locks: false });
  t.after(() => otherSync.close());

  const gate = deferred();
  void runFlow(createFlow({ name: "save", action: () => gate.promise }), {}, { events: quiet, flowId: "f-1" });
  await waitFor(() => other.getEvents().some((event) => event.flowId === "f-1"), "the run in the other tab");
  quietSync.close();
  quietSync.close();
  assert.deepEqual(
    posted.filter((type) => type === "bye"),
    ["bye"],
  );
  await waitFor(() => other.getEvents().at(-1)?.type === "flow:cancelled", "the run ended");
  const ended = other.getEvents().at(-1);
  assert.equal(ended.stage, "cancelled");
  assert.equal(ended.error.message, "The tab that ran this mutation was closed");

  // After close, its runs stay in its own tab.
  const before = posted.length;
  await runFlow(createFlow({ name: "save", action: async () => "ok" }), {}, { events: quiet });
  gate.resolve();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(posted.length, before);
  assert.equal(other.getEvents().filter((event) => event.type === "flow:cancelled").length, 1);
});

test("with locks: false, a tab whose bye is lost leaves its run in flight in the others", async (t) => {
  const channel = uniqueChannel();
  const quiet = createMutationEventStore();
  const quietSync = createTabSync({
    events: quiet,
    channel,
    tabId: "quiet",
    locks: false,
    createChannel: (name) => {
      const real = new BroadcastChannel(name);
      return {
        postMessage: (message) => message.type !== "bye" && real.postMessage(message),
        addEventListener: (type, listener) => real.addEventListener(type, listener),
        removeEventListener: (type, listener) => real.removeEventListener(type, listener),
        close: () => real.close(),
      };
    },
  });
  const other = createMutationEventStore();
  const otherSync = createTabSync({ events: other, channel, tabId: "other", locks: false });
  t.after(() => otherSync.close());
  const gate = deferred();
  void runFlow(createFlow({ name: "save", action: () => gate.promise }), {}, { events: quiet, flowId: "f-1" });
  await waitFor(() => other.getEvents().some((event) => event.flowId === "f-1"), "the run in the other tab");
  quietSync.close();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(other.getEvents().at(-1).type, "flow:start", "nothing tells it the tab is gone");
  gate.resolve();
});

test("a tab that watches another through its lock stops when it closes first", async (t) => {
  const channel = uniqueChannel();
  const first = createMutationEventStore();
  const firstSync = createTabSync({ events: first, channel, tabId: "first" });
  t.after(() => firstSync.close());
  const second = createMutationEventStore();
  const secondSync = createTabSync({ events: second, channel, tabId: "second" });
  const gate = deferred();
  void runFlow(createFlow({ name: "save", action: () => gate.promise }), {}, { events: first, flowId: "f-1" });
  await waitFor(() => second.getEvents().some((event) => event.flowId === "f-1"), "the run in the second tab");
  const count = second.getEvents().length;
  secondSync.close();
  firstSync.close();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(second.getEvents().length, count, "a closed tab takes no more events, not even the ended runs");
  gate.resolve();
});
