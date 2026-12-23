// React's two modes that change how components run: rendering on the server and
// hydrating that HTML in the browser, and <StrictMode>, which mounts, unmounts
// and mounts every component again and calls the render functions twice.
//
// The server part runs first, before any DOM exists, so an import or a render
// that touches `window`, `document` or `localStorage` fails here.
import test from "node:test";
import assert from "node:assert/strict";

assert.equal(typeof window, "undefined", "the server part needs a process with no DOM");

const React = (await import("react")).default;
const { StrictMode, act } = await import("react");
const { renderToString } = await import("react-dom/server");
const mutaflow = await import("../packages/mutaflow/dist/index.js");
const hooks = await import("../packages/mutaflow/dist/react.js");
const { createMemoryOutboxStorage, createMutationOutbox } = await import("../packages/mutaflow/dist/outbox.js");
const { MutaflowDevtools, OutboxPanel } = await import("../packages/devtools/dist/index.js");

const h = React.createElement;
const { createFlow, createMutationEventStore, createResourceStore, defineResource } = mutaflow;
const {
  useFlow,
  useFlowForm,
  useFlowState,
  useMutationEvents,
  useMutationState,
  useOptimisticFlow,
  useOutbox,
  useResolvedId,
  useResource,
} = hooks;

const todosKey = defineResource("todos");
const serverTodos = [{ id: "1", title: "Milk", done: false }];

function setup({ action = async (input) => ({ ...serverTodos[0], ...input }) } = {}) {
  const events = createMutationEventStore();
  const store = createResourceStore();
  store.set(todosKey, serverTodos);
  const toggle = createFlow({
    name: "toggle",
    action,
    optimistic: {
      target: todosKey,
      apply: (todos, input) => todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)),
    },
  });
  const rename = createFlow({
    name: "rename",
    action: async (input) => input,
  });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [toggle], events });
  return { events, store, toggle, rename, outbox };
}

// Every hook of mutaflow/react and the devtools, as an app would render them.
function App({ deps, todos }) {
  const { events, store, toggle, rename, outbox } = deps;
  const save = useFlow(toggle, { events, store });
  const optimisticToggle = useOptimisticFlow(toggle, todos, { events });
  const fromStore = useResource(todosKey, store);
  const state = useMutationState(toggle, { events });
  const stage = useFlowState(events, "toggle");
  const log = useMutationEvents(events);
  const { pending } = useOutbox(outbox);
  const id = useResolvedId("tmp_1");
  const form = useFlowForm(rename, { events, parse: (formData) => ({ title: String(formData.get("title") ?? "") }) });
  return h(
    "main",
    null,
    h("p", { id: "status" }, `${save.stage}|${save.pending}|${stage}|${state.pending}|${log.length}|${pending}|${id}`),
    h(
      "ul",
      null,
      optimisticToggle.state.map((todo) => h("li", { key: todo.id }, `${todo.title}:${todo.done}`)),
      (fromStore ?? []).map((todo) => h("li", { key: `store-${todo.id}` }, `store ${todo.title}`)),
    ),
    h("form", { action: form.action }, h("input", { name: "title", defaultValue: form.values.title ?? "" })),
    h("button", { id: "toggle", onClick: () => save.run({ id: "1", done: true }) }, "Toggle"),
    h(MutaflowDevtools, { store: events, outbox }),
  );
}

let serverHtml;
let devtoolsHtml;

test("every hook and the devtools render on the server, with no DOM", () => {
  serverHtml = renderToString(h(App, { deps: setup(), todos: serverTodos }));

  assert.match(serverHtml, /idle\|false\|idle\|false\|0\|0\|tmp_1/);
  assert.match(serverHtml, /Milk:false/);
  assert.match(serverHtml, /store Milk/);
  assert.match(serverHtml, /<form/);
  assert.match(serverHtml, /aria-expanded="false"/, "the devtools render closed");
  devtoolsHtml = renderToString(h(MutaflowDevtools, { store: setup().events }));
});

// Next.js prerenders Client Components too, and with `cacheComponents` it
// fails the build when a render reads the clock or a random number: the HTML
// would differ on every request. With no runs yet, rendering must not do either.
test("rendering with no runs reads neither the clock nor Math.random, so Next.js can prerender it", () => {
  const now = Date.now;
  const random = Math.random;
  const reads = [];
  Date.now = () => (reads.push("Date.now()"), now());
  Math.random = () => (reads.push("Math.random()"), random());
  try {
    const deps = setup();
    renderToString(h(App, { deps, todos: serverTodos }));
    renderToString(h(OutboxPanel, { outbox: deps.outbox }));
  } finally {
    Date.now = now;
    Math.random = random;
  }
  assert.deepEqual(reads, []);
});

// A stand-in for a Server Action reference as react-server-dom makes it: React
// renders a form whose action has `$$FORM_ACTION` as a plain HTML form that
// posts to the server, so it works before JavaScript has loaded.
function serverReference(id, fn) {
  const formAction = () => {
    const data = new FormData();
    data.append(`$ACTION_ID_${id}`, "");
    return { name: `$ACTION_REF_${id}`, method: "POST", encType: "multipart/form-data", data };
  };
  const reference = (target) =>
    Object.assign(target, {
      $$FORM_ACTION: formAction,
      bind: (self, ...args) => reference(Function.prototype.bind.call(target, self, ...args)),
    });
  return reference(fn);
}

const parseTitle = (formData) => ({ title: String(formData.get("title") ?? "") });

function ProgressiveForm({ flow, formAction }) {
  const form = useFlowForm(flow, { parse: parseTitle, formAction });
  return h(
    "form",
    { action: form.action },
    h("input", { name: "title", defaultValue: form.values.title ?? "" }),
    h("output", null, `${form.formState.status}|${form.fieldErrors.title?.join(",") ?? ""}`),
  );
}

let progressiveHtml;

test("with formAction, the server renders a form that posts to the server action, with no JavaScript needed", () => {
  const flow = createFlow({ name: "saveTitle", action: async (input) => input });
  const formAction = serverReference("saveTitle", async (state) => state);

  progressiveHtml = renderToString(h(ProgressiveForm, { flow, formAction }));
  const plain = renderToString(h(ProgressiveForm, { flow }));

  assert.match(progressiveHtml, /<form[^>]*method="POST"/);
  assert.match(progressiveHtml, /<form[^>]*encType="multipart\/form-data"/);
  assert.match(progressiveHtml, /<input type="hidden" name="\$ACTION_ID_saveTitle"/);
  assert.match(progressiveHtml, /<input type="hidden" name="\$ACTION_KEY"/, "useActionState marks the state the response belongs to");
  assert.doesNotMatch(plain, /\$ACTION_/, "without formAction the form is the client-only one");
});

// From here on, a browser.
const { JSDOM } = await import("jsdom");
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
for (const name of ["window", "document", "HTMLElement", "Node", "navigator", "localStorage", "MutationObserver"]) {
  Object.defineProperty(globalThis, name, { value: dom.window[name], configurable: true, writable: true });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot, hydrateRoot } = await import("react-dom/client");

async function hydrate(html, element) {
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);
  const recoverable = [];
  const consoleErrors = [];
  const original = console.error;
  console.error = (...args) => consoleErrors.push(args.map(String).join(" "));
  let root;
  try {
    await act(async () => {
      root = hydrateRoot(container, element, { onRecoverableError: (error) => recoverable.push(error) });
    });
  } finally {
    console.error = original;
  }
  return { container, root, recoverable, consoleErrors, cleanup: () => (act(() => root.unmount()), container.remove()) };
}

test("the server HTML hydrates with no mismatch", async () => {
  const deps = setup();
  const page = await hydrate(serverHtml, h(App, { deps, todos: serverTodos }));

  try {
    assert.deepEqual(page.recoverable.map(String), []);
    assert.deepEqual(page.consoleErrors, []);
    // Hydrated, so it works: a click runs the flow.
    await act(async () => page.container.querySelector("#toggle").click());
    await act(async () => {});
    assert.match(page.container.querySelector("#status").textContent, /^success\|false\|success\|false\|3\|0\|tmp_1$/);
  } finally {
    page.cleanup();
    localStorage.clear();
  }
});

test("with formAction, the form hydrates with no mismatch, and then a submission runs the flow, not the server action", async () => {
  const runs = [];
  const posts = [];
  const flow = createFlow({ name: "saveTitle", action: async (input) => (runs.push(input.title), input) });
  const formAction = serverReference("saveTitle", async (state) => (posts.push(state), state));
  const nodeFormData = globalThis.FormData;
  globalThis.FormData = dom.window.FormData;
  const page = await hydrate(progressiveHtml, h(ProgressiveForm, { flow, formAction }));

  try {
    assert.deepEqual(page.recoverable.map(String), []);
    assert.deepEqual(page.consoleErrors, []);
    page.container.querySelector("input[name=title]").value = "Milk";
    await act(async () => page.container.querySelector("form").requestSubmit());
    await act(async () => {});
    assert.deepEqual(runs, ["Milk"]);
    assert.deepEqual(posts, []);
    assert.equal(page.container.querySelector("output").textContent, "success|");
  } finally {
    page.cleanup();
    globalThis.FormData = nodeFormData;
  }
});

test("devtools left open before a reload hydrate the closed server HTML with no mismatch, then open", async () => {
  localStorage.setItem("mutaflow-devtools", JSON.stringify({ open: true, tab: "timeline", seenAt: 0 }));
  const deps = setup();
  const page = await hydrate(devtoolsHtml, h(MutaflowDevtools, { store: deps.events }));

  try {
    assert.deepEqual(page.recoverable.map(String), []);
    assert.deepEqual(page.consoleErrors, []);
    assert.equal(page.container.querySelector("[aria-expanded]").getAttribute("aria-expanded"), "true");
  } finally {
    page.cleanup();
    localStorage.clear();
  }
});

async function renderStrict(element) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(h(StrictMode, null, element)));
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

// Counts the subscriptions an event store has, through its subscribe().
function countSubscriptions(store) {
  const subscribe = store.subscribe;
  const counter = { live: 0 };
  store.subscribe = (listener) => {
    counter.live += 1;
    const unsubscribe = subscribe(listener);
    return () => {
      counter.live -= 1;
      unsubscribe();
    };
  };
  return counter;
}

test("StrictMode: a run calls the action once, reports each event once, and unmounting leaves no subscription", async () => {
  const calls = [];
  const deps = setup({
    action: async (input) => {
      calls.push(input);
      return { ...serverTodos[0], ...input };
    },
  });
  const subscriptions = countSubscriptions(deps.events);
  const page = await renderStrict(h(App, { deps, todos: serverTodos }));

  try {
    await act(async () => page.container.querySelector("#toggle").click());
    await act(async () => {});

    assert.deepEqual(calls, [{ id: "1", done: true }]);
    assert.deepEqual(
      deps.events.getEvents().map((event) => event.type),
      ["flow:start", "flow:optimistic-applied", "flow:success"],
    );
    assert.match(page.container.querySelector("#status").textContent, /^success\|false\|success\|false\|3\|0\|tmp_1$/);
    assert.deepEqual(deps.store.get(todosKey), [{ id: "1", title: "Milk", done: true }]);
    assert.ok(subscriptions.live > 0);
  } finally {
    await page.unmount();
  }
  assert.equal(subscriptions.live, 0, "every subscription is released on unmount");
  deps.outbox.stop?.();
});

test("StrictMode: the second mount does not abort a run, and unmounting still does", async () => {
  let release;
  // An action that stops on its signal, as a fetch does: a run waits for its action.
  const deps = setup({
    action: (_input, { signal }) =>
      new Promise((resolve, reject) => {
        release = resolve;
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
  });
  let api;
  function Saver() {
    api = useFlow(deps.toggle, { events: deps.events, store: deps.store });
    return h("p", null, api.stage);
  }
  const page = await renderStrict(h(Saver));

  let run;
  await act(async () => {
    run = api.run({ id: "1", done: true });
  });
  assert.equal(page.container.textContent, "optimistic");
  assert.deepEqual(deps.store.get(todosKey), [{ id: "1", title: "Milk", done: true }]);

  await act(async () => release({ id: "1", title: "Milk", done: true }));
  assert.equal((await run).status, "success");
  assert.equal(page.container.textContent, "success");

  // A run in flight when the component goes away is cancelled and rolled back.
  await act(async () => {
    run = api.run({ id: "1", done: false });
  });
  await page.unmount();
  assert.equal((await run).status, "cancelled");
  assert.deepEqual(deps.store.get(todosKey), [{ id: "1", title: "Milk", done: true }]);
});

test("StrictMode: useOptimisticFlow shows the optimistic item once, and drops it when the run fails", async () => {
  let fail;
  const deps = setup({ action: () => new Promise((_, reject) => (fail = reject)) });
  let api;
  function List() {
    api = useOptimisticFlow(deps.toggle, serverTodos, { events: deps.events });
    return h("p", null, api.state.map((todo) => `${todo.title}:${todo.done}`).join(","));
  }
  const page = await renderStrict(h(List));

  try {
    let run;
    await act(async () => {
      run = api.run({ id: "1", done: true });
    });
    assert.equal(page.container.textContent, "Milk:true");

    await act(async () => fail(new Error("offline")));
    assert.equal((await run).status, "error");
    assert.equal(page.container.textContent, "Milk:false");
    assert.deepEqual(
      deps.events.getEvents().map((event) => event.type),
      ["flow:start", "flow:optimistic-applied", "flow:rolled-back", "flow:error"],
    );
  } finally {
    await page.unmount();
  }
});

test("StrictMode: useOptimisticFlow with an outbox keeps a change queued offline on screen, after a reload too, and shows it once", async () => {
  let online = false;
  const add = createFlow({
    name: "addTodo",
    action: async (input) => {
      if (!online) throw new TypeError("Failed to fetch");
      return { ...input, done: false };
    },
    optimistic: { target: todosKey, apply: (todos, input) => [...todos, { ...input, done: false }] },
  });
  const storage = createMemoryOutboxStorage();
  const outbox = createMutationOutbox({ storage, flows: [add], retryDelayMs: () => 0 });
  const seen = [];
  let api;
  function List({ todos, outbox }) {
    api = useOptimisticFlow(add, todos, { outbox });
    const text = api.state.map((todo) => todo.title).join(",");
    seen.push(text);
    return h("p", null, text);
  }

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (todos, box = outbox) => act(async () => root.render(h(StrictMode, null, h(List, { todos, outbox: box }))));
  await render(serverTodos);

  try {
    seen.length = 0;
    let run;
    await act(async () => {
      run = api.run({ id: "2", title: "Bread" });
    });
    assert.equal((await run).queued, true);
    await act(async () => {});
    assert.equal(container.textContent, "Milk,Bread", "still shown while queued");
    assert.ok(!seen.includes("Milk"), "never dropped while it went from the run to the outbox");
    assert.ok(!seen.includes("Milk,Bread,Bread"), "never shown twice");

    // A reload: a new outbox over the same storage shows the entry again.
    const reloaded = createMutationOutbox({ storage, flows: [add], retryDelayMs: () => 0 });
    await reloaded.refresh();
    await render(serverTodos, reloaded);
    assert.equal(container.textContent, "Milk,Bread");

    // Back online: sent, and the revalidated server data has it.
    online = true;
    await act(async () => {
      await reloaded.flush({ force: true });
    });
    const withBread = [...serverTodos, { id: "2", title: "Bread", done: false }];
    await render(withBread, reloaded);
    assert.equal(container.textContent, "Milk,Bread");
    assert.equal(reloaded.getSnapshot().length, 0);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

// An action over HTTP: nothing loads the page's data again but `refresh`.
function createHttpLikePage(t, { useList, outbox: withOutbox = false } = {}) {
  const page = { online: true, saved: serverTodos, seen: [], loads: [] };
  page.toggle = createFlow({
    name: "toggle",
    action: async (input) => {
      if (!page.online) throw new TypeError("Failed to fetch");
      if (input.fail) throw new Error("no");
      page.saved = page.saved.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo));
      if (input.unsent) return mutaflow.actionFailure({ code: "invalid_output" });
      return input;
    },
    optimistic: { target: todosKey, apply: (todos, input) => todos.map((todo) => ({ ...todo, done: input.done })) },
  });
  page.outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [page.toggle], retryDelayMs: () => 0 });

  function List() {
    const [todos, setTodos] = React.useState(serverTodos);
    // As a router does: the promise ends once the loader answered, and the data is set in a transition.
    const refresh = React.useCallback(
      () =>
        new Promise((resolve, reject) => {
          page.loads.push({
            answer: () => {
              React.startTransition(() => setTodos(page.saved));
              resolve();
            },
            fail: reject,
          });
        }),
      [],
    );
    page.api = useList(page, todos, { refresh, ...(withOutbox ? { outbox: page.outbox } : {}) });
    const text = page.api.state.map((todo) => `${todo.title}:${todo.done}`).join(",");
    page.seen.push(text);
    return h("p", null, text);
  }

  page.mount = async () => {
    page.dom = await renderStrict(h(List));
    t.after(() => page.dom.unmount());
    page.seen.length = 0;
  };
  return page;
}

const useToggleList = (page, todos, options) => useOptimisticFlow(page.toggle, todos, options);
const useToggleForm = (page, todos, options) =>
  useFlowForm(page.toggle, { ...options, state: todos, parse: () => ({ id: "1", done: true }) });

for (const [name, useList] of [
  ["useOptimisticFlow", useToggleList],
  ["useFlowForm", useToggleForm],
]) {
  test(`StrictMode: ${name} keeps the optimistic update until refresh has the new data`, async (t) => {
    const page = createHttpLikePage(t, { useList });
    await page.mount();
    const successes = [];

    let run;
    await act(async () => {
      run = page.api.run({ id: "1", done: true }, { onSuccess: () => successes.push(page.loads.length) });
    });
    assert.equal(page.loads.length, 1, "refreshed once");
    assert.equal(page.dom.container.textContent, "Milk:true", "still optimistic while the data loads");
    assert.equal(page.api.pending, true);

    await act(async () => page.loads[0].answer());
    assert.equal((await run).status, "success");
    assert.equal(page.dom.container.textContent, "Milk:true");
    assert.ok(!page.seen.slice(page.seen.indexOf("Milk:true")).includes("Milk:false"), "never flickered back");
    assert.equal(page.api.pending, false);
    assert.deepEqual(successes, [1], "onSuccess runs once the data is there");
  });
}

test("StrictMode: a failed run does not refresh, and a refresh that throws does not fail the run", async (t) => {
  const page = createHttpLikePage(t, { useList: useToggleList });
  await page.mount();
  const logged = t.mock.method(console, "error", () => {});

  await act(async () => {
    assert.equal((await page.api.run({ id: "1", done: true, fail: true })).status, "error");
  });
  assert.equal(page.loads.length, 0);
  assert.equal(page.dom.container.textContent, "Milk:false");

  let run;
  await act(async () => {
    run = page.api.run({ id: "1", done: true });
  });
  await act(async () => page.loads[0].fail(new Error("loader down")));
  assert.equal((await run).status, "success");
  assert.match(logged.mock.calls.at(-1).arguments[0], /toggle: refresh threw/);
});

test("StrictMode: a run whose result could not be sent refreshes, because the change was made", async (t) => {
  const page = createHttpLikePage(t, { useList: useToggleList });
  await page.mount();

  let run;
  await act(async () => {
    run = page.api.run({ id: "1", done: true, unsent: true });
  });
  assert.equal(page.loads.length, 1);
  await act(async () => page.loads[0].answer());
  assert.equal((await run).error.code, "invalid_output");
  assert.equal(page.dom.container.textContent, "Milk:true");
  assert.ok(!page.seen.slice(page.seen.indexOf("Milk:true")).includes("Milk:false"), "never flickered back");
});

test("StrictMode: a change the outbox sends later stays on screen until refresh has it", async (t) => {
  const page = createHttpLikePage(t, { useList: useToggleList, outbox: true });
  await page.mount();

  page.online = false;
  await act(async () => {
    assert.equal((await page.api.run({ id: "1", done: true })).queued, true);
  });
  assert.equal(page.dom.container.textContent, "Milk:true");
  assert.equal(page.loads.length, 0, "nothing to load yet");

  page.online = true;
  page.seen.length = 0;
  await act(async () => {
    await page.outbox.flush({ force: true });
  });
  assert.equal(page.outbox.getSnapshot().length, 0);
  assert.equal(page.loads.length, 1, "refreshed once, StrictMode included");
  assert.equal(page.dom.container.textContent, "Milk:true");

  await act(async () => page.loads[0].answer());
  assert.equal(page.dom.container.textContent, "Milk:true");

  // A run of the hook itself with the outbox refreshes once too, not once more for its entry.
  await act(async () => {
    void page.api.run({ id: "1", done: false });
  });
  assert.equal(page.loads.length, 2);
  await act(async () => page.loads[1].answer());
  assert.equal(page.loads.length, 2);
  assert.equal(page.dom.container.textContent, "Milk:false");
});

test("StrictMode: useFlowForm stops showing the last submission's errors while the next one runs", async () => {
  const { actionFailure } = mutaflow;
  const answers = [];
  const save = createFlow({
    name: "saveTitle",
    action: () => new Promise((resolve) => answers.push(resolve)),
  });
  const rendered = [];
  function Form() {
    const form = useFlowForm(save, { parse: (formData) => ({ title: String(formData.get("title") ?? "") }) });
    const text = `${form.pending}|${form.fieldErrors.title?.join(",") ?? ""}|${form.formErrors.join(",")}|${form.formState.status}`;
    rendered.push(text);
    return h(
      "form",
      { action: form.action },
      h("input", { name: "title", defaultValue: form.values.title ?? "" }),
      h("output", null, text),
    );
  }

  // React builds the FormData from the form element, so it needs the DOM's FormData.
  const nodeFormData = globalThis.FormData;
  globalThis.FormData = dom.window.FormData;
  const page = await renderStrict(h(Form));
  const submit = (title) =>
    act(async () => {
      page.container.querySelector("input").value = title;
      page.container.querySelector("form").requestSubmit();
    });
  const answer = (value) => act(async () => answers.shift()(value));
  const output = () => page.container.querySelector("output").textContent;

  try {
    await submit("Milk");
    await answer(actionFailure({ code: "taken", fieldErrors: { title: ["Taken"] }, formErrors: ["Try another"] }));
    assert.equal(output(), "false|Taken|Try another|invalid");

    rendered.length = 0;
    await submit("Bread");
    assert.equal(output(), "true|||invalid", "the old errors are gone while the new submission runs");
    await answer({ title: "Bread" });
    assert.equal(output(), "false|||success");
    assert.ok(!rendered.some((text) => text.startsWith("true|Taken")), "never shown with a pending submission");
  } finally {
    await page.unmount();
    globalThis.FormData = nodeFormData;
  }
});

test("StrictMode: run callbacks: the hook's then the run's, once each, awaited, with the latest ones and never after unmount", async () => {
  const log = [];
  const answers = [];
  const save = createFlow({
    name: "saveNote",
    // Stops on its signal, as a fetch does, so a cancel ends the run.
    action: (input, { signal }) =>
      new Promise((resolve, reject) => {
        answers.push({ resolve, reject, input });
        signal?.addEventListener("abort", () => reject(signal.reason));
      }),
  });
  let api;
  function Note({ tag }) {
    api = useFlow(save, {
      onSuccess: async (data, input, result) => {
        await Promise.resolve();
        log.push(`hook ${tag} success ${data.text} ${input.text} ${result.status}`);
      },
      onError: (error, input, result) => log.push(`hook ${tag} error ${error.message} ${result.status}`),
      onSettled: (result) => log.push(`hook ${tag} settled ${result.status}`),
    });
    return h("p", null, api.stage);
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (tag) => act(async () => root.render(h(StrictMode, null, h(Note, { tag }))));
  await render("v1");
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args.map(String).join(" "));

  try {
    // Success: the hook's callbacks, then the run's; the run resolves after them.
    let run;
    await act(async () => {
      run = api.run(
        { text: "a" },
        {
          onSuccess: () => {
            log.push("run success");
            throw new Error("toast failed");
          },
          onSettled: () => log.push("run settled"),
        },
      );
    });
    // Rendered again with new callbacks while the run is in flight: the new ones are called.
    await render("v2");
    await act(async () => answers.shift().resolve({ text: "A" }));
    const result = await run;
    assert.equal(result.status, "success", "a callback that throws does not change the result");
    assert.deepEqual(log, ["hook v2 success A a success", "hook v2 settled success", "run success", "run settled"]);
    assert.equal(logged.length, 1);
    assert.match(logged[0], /saveNote: onSuccess threw.*toast failed/);

    // Failure: onError and onSettled, not onSuccess.
    log.length = 0;
    await act(async () => {
      run = api.run({ text: "b" });
    });
    await act(async () => answers.shift().reject(new Error("offline")));
    await run;
    assert.deepEqual(log, ["hook v2 error offline error", "hook v2 settled error"]);

    // Cancelled: only onSettled.
    log.length = 0;
    await act(async () => {
      run = api.run({ text: "c" }, { onError: () => log.push("run error") });
      api.cancel();
    });
    answers.shift();
    assert.equal((await run).status, "cancelled");
    assert.deepEqual(log, ["hook v2 settled cancelled"]);

    // Unmounted while a run is in flight: no callback.
    log.length = 0;
    await act(async () => {
      run = api.run({ text: "d" }, { onSettled: () => log.push("run settled") });
    });
    await act(async () => root.unmount());
    answers.shift()?.resolve({ text: "D" });
    await run;
    assert.deepEqual(log, []);
  } finally {
    console.error = original;
    container.remove();
  }
});

test("StrictMode: useFlowForm calls onSuccess once for a submission", async () => {
  const seen = [];
  const save = createFlow({ name: "saveTitle", action: async (input) => ({ id: "t1", ...input }) });
  function Form() {
    const form = useFlowForm(save, {
      parse: (formData) => ({ title: String(formData.get("title") ?? "") }),
      onSuccess: (data) => seen.push(data),
    });
    return h("form", { action: form.action }, h("input", { name: "title", defaultValue: "" }));
  }
  const nodeFormData = globalThis.FormData;
  globalThis.FormData = dom.window.FormData;
  const page = await renderStrict(h(Form));

  try {
    await act(async () => {
      page.container.querySelector("input").value = "Milk";
      page.container.querySelector("form").requestSubmit();
    });
    await act(async () => {});
    assert.deepEqual(seen, [{ id: "t1", title: "Milk" }]);
  } finally {
    await page.unmount();
    globalThis.FormData = nodeFormData;
  }
});

test("StrictMode: the devtools subscribe once and let go on unmount", async () => {
  const deps = setup();
  const subscriptions = countSubscriptions(deps.events);
  const page = await renderStrict(h(MutaflowDevtools, { store: deps.events, storageKey: null }));

  try {
    await mutaflow.runFlow(deps.toggle, { id: "1", done: true }, { events: deps.events });
    await act(async () => {});
    assert.equal(subscriptions.live, 1, "one subscription after the second mount");
  } finally {
    await page.unmount();
  }
  assert.equal(subscriptions.live, 0);
});
