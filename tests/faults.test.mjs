// Fault injection and time travel: break the network of one flow on purpose,
// and step through what the runs did.
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

import {
  createFaultInjector,
  createFlow,
  createMutationEventStore,
  createRecording,
  createResourceStore,
  FlowActionError,
  getConflict,
  InjectedFaultError,
  installFaultInjector,
  runFlow,
} from "../packages/mutaflow/dist/index.js";
import { createMutationOutbox, createMemoryOutboxStorage } from "../packages/mutaflow/dist/outbox.js";

// The DOM must exist before react-dom loads: it checks for it once, when imported.
const dom = new JSDOM("<!doctype html><html><body></body></html>");
globalThis.window = dom.window;
globalThis.document = dom.window.document;
// Node 20 has no global navigator; react-dom reads it.
if (!globalThis.navigator) Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Node = dom.window.Node;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { default: React, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { describeFault, FaultInjectionPanel, MutationTimeTravelPanel, timeTravelFrames } = await import("../packages/devtools/dist/index.js");

function renameFlow(log) {
  return createFlow({
    name: "renameTodo",
    action: async (input) => { log.push(input.title); return { title: input.title }; },
    optimistic: { target: "todo", apply: (todo, input) => ({ ...todo, title: input.title }) },
  });
}

test("offline and server errors fail without calling the action, and are retried", async () => {
  const log = [];
  const faults = createFaultInjector();
  faults.set("renameTodo", { offline: true, times: 1 });

  const run = await runFlow(renameFlow(log), { title: "Oat" }, { faults, retries: 1 });

  assert.equal(run.status, "success");
  assert.equal(run.attempts, 2, "the first attempt was offline");
  assert.deepEqual(log, ["Oat"]);
  assert.deepEqual(faults.list(), [], "times: 1 removes the fault after one attempt");

  faults.set("*", { serverError: 503 });
  const failed = await runFlow(renameFlow(log), { title: "Soy" }, { faults, store: createResourceStore({ todo: { title: "Milk" } }) });
  assert.equal(failed.status, "error");
  assert.ok(failed.error instanceof InjectedFaultError);
  assert.equal(failed.error.status, 503);
  assert.equal(failed.rolledBack, true);
  assert.deepEqual(log, ["Oat"]);
});

test("a lost response calls the action but fails the run, so an outbox queues it with the same mutation id", async () => {
  const log = [];
  const flow = renameFlow(log);
  const faults = createFaultInjector();
  faults.set("renameTodo", { lostResponse: true, times: 1 });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow] });

  const run = await runFlow(flow, { title: "Oat" }, { faults, outbox, mutationId: "m-1" });

  assert.equal(run.status, "error");
  assert.equal(run.queued, true);
  assert.deepEqual(log, ["Oat"], "the server saved it");
  const pending = await outbox.refresh();
  assert.equal(pending[0].mutationId, "m-1");

  const flushed = await outbox.flush({ force: true });
  assert.equal(flushed.settled, 1);
  assert.deepEqual(log, ["Oat", "Oat"], "sent again; the server's idempotency turns this into one change");
});

test("a conflict fault answers with a conflict failure; latency waits and can be cancelled", async () => {
  const log = [];
  const faults = createFaultInjector();
  faults.set("renameTodo", { conflict: { currentVersion: 7, current: { title: "Theirs" } } });

  const conflicted = await runFlow(renameFlow(log), { title: "Mine" }, { faults });
  assert.ok(conflicted.error instanceof FlowActionError);
  assert.equal(conflicted.error.code, "conflict");
  assert.deepEqual(getConflict(conflicted.error).current, { title: "Theirs" });
  assert.deepEqual(log, []);

  faults.set("renameTodo", { latencyMs: 30 });
  const started = Date.now();
  assert.equal((await runFlow(renameFlow(log), { title: "Slow" }, { faults })).status, "success");
  assert.ok(Date.now() - started >= 25);

  faults.set("renameTodo", { latencyMs: 10_000 });
  const controller = new AbortController();
  const slow = runFlow(renameFlow(log), { title: "Never" }, { faults, signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  assert.equal((await slow).status, "cancelled");
  assert.deepEqual(log, ["Slow"]);
});

test("probability uses the random source, and an installed injector applies to every run", async () => {
  const log = [];
  const draws = [0.9, 0.1];
  const faults = createFaultInjector({ random: () => draws.shift() });
  faults.set("renameTodo", { offline: true, probability: 0.5 });
  const uninstall = installFaultInjector(faults);

  try {
    assert.equal((await runFlow(renameFlow(log), { title: "Lucky" })).status, "success");
    assert.equal((await runFlow(renameFlow(log), { title: "Unlucky" })).status, "error");
  } finally {
    uninstall();
  }

  assert.equal((await runFlow(renameFlow(log), { title: "After" })).status, "success", "uninstalled");
  assert.deepEqual(log, ["Lucky", "After"]);
  assert.equal(describeFault({ latencyMs: 2000, lostResponse: true, probability: 0.25, times: 3 }), "2000 ms, lost response, 25%, 3×");
});

test("time travel frames show where every run stood at each event", async () => {
  const events = createMutationEventStore();
  const flow = renameFlow([]);
  let release;
  const slow = createFlow({ name: "slowRename", action: () => new Promise((resolve) => { release = resolve; }) });

  const pending = runFlow(slow, {}, { events, flowId: "slow" });
  await runFlow(flow, { title: "Oat" }, { events, flowId: "fast" });
  release({});
  await pending;

  const frames = timeTravelFrames(createRecording(events));
  const fastDone = frames.find((frame) => frame.event.flowId === "fast" && frame.event.type === "flow:success");

  assert.equal(frames.length, events.getEvents().length);
  assert.deepEqual(fastDone.runs.map((run) => [run.flowId, run.state, run.ended]), [["slow", "start", false], ["fast", "success", true]]);
  assert.deepEqual(frames.at(-1).runs.map((run) => run.ended), [true, true]);
  assert.equal(frames[0].elapsedMs, 0);
});

async function render(element) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(element); });
  return { container, cleanup: async () => { await act(async () => root.unmount()); container.remove(); } };
}

function setValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set;
  setter.call(input, value);
  input.dispatchEvent(new window.Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
}

test("the fault panel sets, lists and removes faults per flow", async () => {
  const faults = createFaultInjector();
  const view = await render(React.createElement(FaultInjectionPanel, { injector: faults, flowNames: ["renameTodo", "deleteTodo"] }));
  const $ = (selector) => view.container.querySelector(selector);
  const button = (text) => [...view.container.querySelectorAll("button")].find((item) => item.textContent === text);

  try {
    assert.match(view.container.textContent, /No faults/);
    await act(async () => setValue($("select[name=fault-flow]"), "renameTodo"));
    await act(async () => setValue($("input[name=fault-latency]"), "1500"));
    await act(async () => $("input[name=fault-lost]").click());
    await act(async () => button("Apply fault").click());

    assert.deepEqual(faults.list(), [{ flowName: "renameTodo", fault: { latencyMs: 1500, lostResponse: true } }]);
    assert.match(view.container.textContent, /renameTodo: 1500 ms, lost response/);

    await act(async () => { faults.set("*", { offline: true }); });
    assert.match(view.container.textContent, /\*: offline/);

    await act(async () => view.container.querySelector("[aria-label='Remove the fault of renameTodo']").click());
    assert.deepEqual(faults.list().map((item) => item.flowName), ["*"]);
    await act(async () => button("Clear faults").click());
    assert.match(view.container.textContent, /No faults/);
  } finally {
    await view.cleanup();
  }
});

test("the time travel panel steps through a recording", async () => {
  const events = createMutationEventStore();
  await runFlow(renameFlow([]), { title: "Oat" }, { events, flowId: "r1" });
  const recording = createRecording(events);
  const view = await render(React.createElement(MutationTimeTravelPanel, { recording }));
  const step = () => view.container.querySelector("[data-testid=time-travel-step]").textContent;
  const button = (text) => [...view.container.querySelectorAll("button")].find((item) => item.textContent === text);

  try {
    const total = recording.events.length;
    assert.equal(step(), `Step 1 of ${total}`);
    assert.match(view.container.textContent, /renameTodo \(r1\): start …/);

    await act(async () => button("Next").click());
    assert.equal(step(), `Step 2 of ${total}`);
    await act(async () => button("Last").click());
    assert.equal(step(), `Step ${total} of ${total}`);
    assert.match(view.container.textContent, /renameTodo \(r1\): success(?! …)/);
    assert.equal(button("Next").disabled, true);
    await act(async () => button("First").click());
    assert.equal(button("Back").disabled, true);
  } finally {
    await view.cleanup();
  }
});
