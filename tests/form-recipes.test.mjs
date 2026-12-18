// The form library recipes in docs/recipes: react-hook-form and TanStack Form
// run the submission through a mutaflow flow. Each test renders the example
// the page links to, with the real library, and a fake server action.
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

import { actionFailure } from "../packages/mutaflow/dist/index.js";
import { loadExample } from "./helpers/load-example.mjs";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
for (const name of [
  "window",
  "document",
  "HTMLElement",
  "HTMLInputElement",
  "Node",
  "navigator",
  "Event",
  "FormData",
  "MutationObserver",
]) {
  Object.defineProperty(globalThis, name, { value: dom.window[name], configurable: true, writable: true });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createTodoFlowFor } = await loadExample("recipes/forms/create-todo.ts");

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

/** A fake server action: "Milk" is taken, "Down" fails without field errors, anything else is saved after `release()`. */
function fakeServer() {
  const calls = [];
  const waiting = [];
  const action = async (input) => {
    calls.push(input.title);
    if (input.title === "Milk") return actionFailure({ code: "title_taken", fieldErrors: { title: ['"Milk" already exists'] } });
    if (input.title === "Down") return actionFailure({ code: "unavailable", message: "The server is busy." });
    await new Promise((resolve) => waiting.push(resolve));
    return { id: `todo-${calls.length}`, title: input.title };
  };
  return { calls, action, release: () => waiting.splice(0).forEach((resolve) => resolve()) };
}

async function render(Form, server) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const flow = createTodoFlowFor(server.action);
  let todos = [{ id: "1", title: "Bread" }];
  const draw = () => act(async () => root.render(React.createElement(Form, { flow, todos })));
  await draw();
  const input = () => container.querySelector("input[aria-label=Title]");
  return {
    async type(text) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(input(), text);
        input().dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
    },
    async submit() {
      await act(async () => container.querySelector("form").requestSubmit());
      await settle();
    },
    // The server data after a save, as revalidation would bring it.
    async revalidate(next) {
      todos = next;
      await draw();
    },
    value: () => input().value,
    alerts: () => [...container.querySelectorAll("[role=alert]")].map((node) => node.textContent),
    items: () => [...container.querySelectorAll("li")].map((node) => node.textContent),
    cleanup: () => (act(() => root.unmount()), container.remove()),
  };
}

for (const [name, path] of [
  ["react-hook-form", "recipes/forms/react-hook-form.tsx"],
  ["TanStack Form", "recipes/forms/tanstack-form.tsx"],
]) {
  test(`${name}: the schema is checked before the server is called, and server failures land on the field and the form`, async () => {
    const { CreateTodoForm } = await loadExample(path);
    const server = fakeServer();
    const page = await render(CreateTodoForm, server);

    try {
      await page.type("   ");
      await page.submit();
      assert.deepEqual(page.alerts(), ["Title is required"]);
      assert.deepEqual(server.calls, [], "an invalid title never reaches the server");

      await page.type("Milk");
      await page.submit();
      assert.deepEqual(page.alerts(), ['"Milk" already exists'], "a field error from the server is on the field");
      assert.equal(page.value(), "Milk", "what the user typed is kept");
      assert.deepEqual(page.items(), ["Bread"], "the optimistic item is rolled back");

      await page.type("Down");
      await page.submit();
      assert.deepEqual(page.alerts(), ["The server is busy."], "a failure without field errors is a form error");
    } finally {
      page.cleanup();
    }
  });

  test(`${name}: a submission shows the item at once, sends the trimmed input once, and resets the form`, async () => {
    const { CreateTodoForm } = await loadExample(path);
    const server = fakeServer();
    const page = await render(CreateTodoForm, server);

    try {
      await page.type("  Eggs  ");
      await page.submit();
      assert.deepEqual(page.items(), ["Bread", "Eggs (saving)"], "the optimistic item shows while the server works");

      server.release();
      await settle();
      await page.revalidate([
        { id: "1", title: "Bread" },
        { id: "todo-1", title: "Eggs" },
      ]);
      await settle();
      assert.deepEqual(server.calls, ["Eggs"]);
      assert.deepEqual(page.items(), ["Bread", "Eggs"]);
      assert.equal(page.value(), "", "the form is reset after a success");
      assert.deepEqual(page.alerts(), []);
    } finally {
      page.cleanup();
    }
  });
}
