// The devtools panels beyond the overlay: exporting the log and a recording,
// the timeline without groups, loading a recording into time travel, and the
// UI state when storage fails. And useOutbox, the hook the outbox panel uses.
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

import { createFlow, createMutationEventStore, createRecording, runFlow } from "../packages/mutaflow/dist/index.js";
import { createMemoryOutboxStorage, createMutationOutbox } from "../packages/mutaflow/dist/outbox.js";

// The DOM must exist before react-dom loads: it checks for it once, when imported.
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
if (!globalThis.navigator) Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Node = dom.window.Node;
globalThis.localStorage = dom.window.localStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { default: React, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MutaflowDevtools, MutationDevtoolsPanel, MutationTimelinePanel, MutationTimeTravelPanel } =
  await import("../packages/devtools/dist/index.js");
const { useOutbox } = await import("../packages/mutaflow/dist/react.js");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

const buttonNamed = (container, text) => [...container.querySelectorAll("button")].find((button) => button.textContent === text);

async function eventsOfTwoRuns() {
  const events = createMutationEventStore();
  const save = createFlow({ name: "saveNote", action: async (input) => ({ saved: input.title }) });
  const fail = createFlow({
    name: "failNote",
    action: async () => {
      throw new Error("nope");
    },
  });
  await runFlow(save, { title: "Draft" }, { events });
  await runFlow(fail, { title: "Bad" }, { events });
  return events;
}

test("Export log and Export recording download the runs as JSON", async () => {
  const events = await eventsOfTwoRuns();
  const downloads = [];
  const blobs = new Map();
  const { URL } = globalThis;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  const originalClick = dom.window.HTMLAnchorElement.prototype.click;
  URL.createObjectURL = (blob) => {
    const url = `blob:${blobs.size}`;
    blobs.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = (url) => blobs.delete(url);
  dom.window.HTMLAnchorElement.prototype.click = function click() {
    downloads.push({ name: this.download, blob: blobs.get(this.href) });
  };

  const { container, cleanup } = await render(React.createElement(MutationDevtoolsPanel, { store: events }));
  try {
    await act(async () => buttonNamed(container, "Export log").click());
    await act(async () => buttonNamed(container, "Export recording").click());

    assert.equal(downloads.length, 2);
    assert.match(downloads[0].name, /^mutaflow-events-.*\.json$/);
    assert.match(downloads[1].name, /^mutaflow-recording-.*\.json$/);
    const log = JSON.parse(await downloads[0].blob.text());
    assert.equal(log.length, events.getEvents().length);
    assert.equal(
      log.some((event) => event.type === "flow:error" && event.flowName === "failNote"),
      true,
    );
    const recording = JSON.parse(await downloads[1].blob.text());
    assert.equal(recording.format, "mutaflow.recording");
    assert.deepEqual([...new Set(recording.events.map((event) => event.flowName))].sort(), ["failNote", "saveNote"]);
    assert.equal(blobs.size, 0, "the object URLs are revoked");

    await act(async () => buttonNamed(container, "Clear").click());
    assert.equal(events.getEvents().length, 0);
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    dom.window.HTMLAnchorElement.prototype.click = originalClick;
    await cleanup();
  }
});

test("the timeline without groups lists each event, and a click selects it", async () => {
  const events = await eventsOfTwoRuns();
  const selected = [];
  const { container, cleanup } = await render(
    React.createElement(MutationTimelinePanel, {
      store: events,
      groupByFlowId: false,
      onSelectEvent: (event) => selected.push(event),
    }),
  );
  try {
    const items = container.querySelectorAll("li");
    assert.equal(items.length, events.getEvents().length);
    const text = container.textContent;
    assert.match(text, /attempt: 1/);
    assert.match(text, /flow: failNote/);
    assert.match(text, /duration: \d+ ms/);
    await act(async () => items[0].click());
    assert.equal(selected.length, 1);
    assert.equal(selected[0].type, events.getEvents().at(-1).type, "newest first");
  } finally {
    await cleanup();
  }
});

async function chooseFile(input, file) {
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    await sleep(10);
  });
}

test("time travel loads a recording from a file, reports a broken one, and goes back to the page", async () => {
  const events = await eventsOfTwoRuns();
  const other = await eventsOfTwoRuns();
  const recording = createRecording(other.getEvents(), { flowNames: ["saveNote"] });

  const { container, cleanup } = await render(React.createElement(MutationTimeTravelPanel, { store: events }));
  try {
    const step = () => container.querySelector("[data-testid=time-travel-step]").textContent;
    assert.equal(step(), `Step 1 of ${events.getEvents().length}`);
    const input = container.querySelector("input[type=file]");

    await chooseFile(input, new dom.window.File(["{ not json"], "broken.json", { type: "application/json" }));
    assert.match(container.querySelector("[role=alert]").textContent, /Could not load the recording/);

    await chooseFile(input, new dom.window.File([JSON.stringify(recording)], "run.json", { type: "application/json" }));
    assert.equal(container.querySelector("[role=alert]"), null, "the error goes away");
    assert.equal(recording.events.length < events.getEvents().length, true);
    assert.equal(step(), `Step 1 of ${recording.events.length}`);
    assert.match(container.textContent, /saveNote/);

    await act(async () => buttonNamed(container, "Back to this page").click());
    assert.equal(step(), `Step 1 of ${events.getEvents().length}`);

    // No file chosen: nothing changes.
    await chooseFile(input, undefined);
    assert.equal(step(), `Step 1 of ${events.getEvents().length}`);
  } finally {
    await cleanup();
  }
});

test("the overlay still opens when storage throws, and keeps nothing", async () => {
  const events = createMutationEventStore();
  const original = globalThis.localStorage;
  const throwing = {
    getItem() {
      throw new Error("denied");
    },
    setItem() {
      throw new Error("full");
    },
  };
  Object.defineProperty(globalThis, "localStorage", { value: throwing, configurable: true, writable: true });
  const { container, cleanup } = await render(React.createElement(MutaflowDevtools, { store: events }));
  try {
    const button = container.querySelector("button");
    await act(async () => button.click());
    assert.ok(container.querySelector("[role=dialog]"), "the panel opens");
  } finally {
    await cleanup();
    Object.defineProperty(globalThis, "localStorage", { value: original, configurable: true, writable: true });
  }
});

test("useOutbox shows the waiting entries and sends them with flush", async () => {
  let online = false;
  const calls = [];
  const flow = createFlow({
    name: "saveNote",
    action: async (input, context) => {
      calls.push(context.mutationId);
      if (!online) throw new TypeError("Failed to fetch");
      return { saved: input.title };
    },
  });
  const events = createMutationEventStore();
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow], events, retryDelayMs: () => 60_000 });

  const seen = [];
  let api;
  function Pending() {
    api = useOutbox(outbox);
    seen.push(api.pending);
    return React.createElement("span", null, `${api.pending} waiting: ${api.entries.map((entry) => entry.input.title).join(", ")}`);
  }

  const { container, cleanup } = await render(React.createElement(Pending));
  try {
    assert.equal(container.textContent, "0 waiting: ");
    await act(async () => {
      await runFlow(flow, { title: "Draft" }, { outbox, events });
    });
    assert.equal(container.textContent, "1 waiting: Draft");

    online = true;
    // Not due for a minute: a plain flush waits, a forced one sends now.
    await act(async () => {
      await api.flush();
    });
    assert.equal(container.textContent, "1 waiting: Draft");
    await act(async () => {
      await api.flush({ force: true });
    });
    assert.equal(container.textContent, "0 waiting: ");
    assert.equal(calls.length, 2);
    assert.equal(calls[0], calls[1], "sent again with the same mutation id");
  } finally {
    await cleanup();
  }
});
