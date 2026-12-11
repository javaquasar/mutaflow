// <MutaflowDevtools />: the floating button and the panel it opens, with the
// timeline, faults, time travel and outbox tabs.
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

import { createFaultInjector, createFlow, createMutationEventStore, runFlow } from "../packages/mutaflow/dist/index.js";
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
const { devtoolsBadge, MutaflowDevtools, OutboxPanel } = await import("../packages/devtools/dist/index.js");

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

const click = (element) =>
  act(async () => {
    element.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  });
const button = (container, name) =>
  [...container.querySelectorAll("button")].find((node) => (node.getAttribute("aria-label") ?? node.textContent).startsWith(name));

const offlineFlow = () =>
  createFlow({
    name: "saveNote",
    action: async () => {
      throw new TypeError("Failed to fetch");
    },
  });

test("the badge counts runs still going and runs that failed", () => {
  assert.deepEqual(devtoolsBadge([]), { running: 0, failed: 0 });
  assert.deepEqual(
    devtoolsBadge([
      { type: "flow:start", flowId: "a" },
      { type: "flow:start", flowId: "b" },
      { type: "flow:error", flowId: "b" },
      { type: "flow:rolled-back", flowId: "b" },
      { type: "flow:start", flowId: "c" },
      { type: "flow:success", flowId: "c" },
    ]),
    { running: 1, failed: 1 },
  );

  // Failures before seenAt (the panel was looked at since) no longer count.
  const failures = [
    { type: "flow:error", flowId: "a", timestamp: 100 },
    { type: "flow:error", flowId: "b", timestamp: 300 },
  ];
  assert.equal(devtoolsBadge(failures, 200).failed, 1);
  assert.equal(devtoolsBadge(failures, 300).failed, 0);
});

test("the button opens the panel, shows failures, and the panel closes with Escape", async () => {
  localStorage.clear();
  const events = createMutationEventStore();
  const view = await render(React.createElement(MutaflowDevtools, { store: events }));

  const toggle = button(view.container, "Mutaflow devtools");
  assert.equal(toggle.getAttribute("aria-label"), "Mutaflow devtools: 0 running, 0 new failures");
  assert.equal(view.container.querySelector("[role=dialog]"), null, "closed by default");

  await act(async () => {
    await runFlow(offlineFlow(), {}, { events });
  });
  assert.equal(toggle.getAttribute("aria-label"), "Mutaflow devtools: 0 running, 1 new failure");
  assert.equal(view.container.querySelector("[data-testid=devtools-failed]").textContent, "1 ✕");

  await click(toggle);
  const dialog = view.container.querySelector("[role=dialog]");
  assert.ok(dialog);
  assert.match(dialog.textContent, /saveNote/, "the timeline lists the run");
  assert.deepEqual(
    [...dialog.querySelectorAll("[role=tab]")].map((tab) => tab.textContent),
    ["Timeline", "Time travel"],
  );
  assert.equal(document.activeElement.textContent, "Timeline", "the focus moves to the selected tab");
  assert.equal(view.container.querySelector("[data-testid=devtools-failed]"), null, "seen while open");

  // Escape elsewhere on the page (an app's own dialog) leaves it open.
  await act(async () => {
    document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  assert.ok(view.container.querySelector("[role=dialog]"));

  await act(async () => {
    document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  assert.equal(view.container.querySelector("[role=dialog]"), null);
  assert.equal(document.activeElement, toggle, "the focus goes back to the button");
  assert.equal(toggle.getAttribute("aria-label"), "Mutaflow devtools: 0 running, 0 new failures", "the failure was seen");

  await act(async () => {
    await runFlow(offlineFlow(), {}, { events });
  });
  assert.equal(view.container.querySelector("[data-testid=devtools-failed]").textContent, "1 ✕", "only the new one");
  await view.cleanup();
});

test("arrow keys, Home and End move between the tabs", async () => {
  localStorage.clear();
  const events = createMutationEventStore();
  const faults = createFaultInjector();
  const view = await render(React.createElement(MutaflowDevtools, { store: events, faults }));
  await click(button(view.container, "Mutaflow devtools"));
  const key = (name) =>
    act(async () => {
      document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true }));
    });
  const selected = () => view.container.querySelector("[role=tab][aria-selected=true]").textContent;

  await key("ArrowRight");
  assert.equal(selected(), "Faults");
  assert.equal(document.activeElement.textContent, "Faults");
  await key("End");
  assert.equal(selected(), "Time travel");
  await key("ArrowRight");
  assert.equal(selected(), "Timeline", "wraps around");
  await key("ArrowLeft");
  assert.equal(selected(), "Time travel");
  await key("Home");
  assert.equal(selected(), "Timeline");
  const panel = view.container.querySelector("[role=tabpanel]");
  assert.equal(panel.getAttribute("aria-labelledby"), "mutaflow-devtools-tab-timeline");
  assert.deepEqual(
    [...view.container.querySelectorAll("[role=tab]")].map((tab) => tab.tabIndex),
    [0, -1, -1],
  );
  await view.cleanup();
});

test("faults and outbox get their tabs, and the open tab is kept across reloads", async () => {
  localStorage.clear();
  const events = createMutationEventStore();
  const faults = createFaultInjector();
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [offlineFlow()] });

  let view = await render(React.createElement(MutaflowDevtools, { store: events, faults, outbox, initialIsOpen: true }));
  assert.deepEqual(
    [...view.container.querySelectorAll("[role=tab]")].map((tab) => tab.textContent),
    ["Timeline", "Faults", "Time travel", "Outbox"],
  );

  await click(button(view.container, "Outbox"));
  assert.ok(view.container.querySelector("[aria-label=Outbox]"));
  await view.cleanup();

  // A reload: the panel opens again on the outbox.
  view = await render(React.createElement(MutaflowDevtools, { store: events, faults, outbox }));
  assert.ok(view.container.querySelector("[aria-label=Outbox]"));
  assert.equal(button(view.container, "Outbox").getAttribute("aria-selected"), "true");
  await view.cleanup();

  // storageKey: null keeps nothing.
  view = await render(React.createElement(MutaflowDevtools, { store: events, storageKey: null }));
  assert.equal(view.container.querySelector("[role=dialog]"), null);
  await view.cleanup();
});

test("the outbox panel lists waiting mutations, sends them now and discards one", async () => {
  let online = false;
  const sent = [];
  const flow = createFlow({
    name: "saveNote",
    action: async (input) => {
      if (!online) throw new TypeError("Failed to fetch");
      sent.push(input.title);
      return input;
    },
  });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow] });
  await runFlow(flow, { title: "First" }, { outbox, mutationId: "m-1" });
  await runFlow(flow, { title: "Second" }, { outbox, mutationId: "m-2" });

  const view = await render(React.createElement(OutboxPanel, { outbox }));
  await act(async () => {
    await outbox.refresh();
  });
  assert.equal(view.container.querySelector("[data-testid=outbox-count]").textContent, "2 waiting");
  assert.match(view.container.textContent, /1 attempt · next in \d+ s · Failed to fetch/);
  assert.match(view.container.textContent, /"title": "First"/);

  await click(button(view.container, "Discard m-2"));
  await act(async () => {
    await outbox.refresh();
  });
  assert.equal(view.container.querySelector("[data-testid=outbox-count]").textContent, "1 waiting");

  online = true;
  await click(button(view.container, "Send now"));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  assert.deepEqual(sent, ["First"]);
  assert.equal(view.container.querySelector("[data-testid=outbox-count]").textContent, "Nothing waiting");
  await view.cleanup();
});
