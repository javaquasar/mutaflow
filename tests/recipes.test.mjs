// The recipes and migration guides in docs/recipes and docs/migration: each
// test runs what its page shows (examples/integrations/src/recipes and
// src/migrate hold the typed versions).
import test from "node:test";
import assert from "node:assert/strict";

import { QueryClient } from "@tanstack/query-core";

import { actionFailure, createFlow, isMutationSkippedError, createMutationEventStore, createResourceStore, runFlow } from "../packages/mutaflow/dist/index.js";
import { createMemoryOutboxStorage, createMutationOutbox } from "../packages/mutaflow/dist/outbox.js";
import { defineMutation } from "../packages/mutaflow/dist/next.js";
import { createMemoryIdempotencyStore, createMutationAction } from "../packages/mutaflow/dist/next/server.js";
import { createNextSafeActionFlow, isNextSafeActionError } from "../packages/mutaflow/dist/next-safe-action.js";
import { createQueryCacheStore, queryTarget } from "../packages/mutaflow/dist/query.js";
import { createSagaRunner, defineSaga } from "../packages/mutaflow/dist/saga.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const deferred = () => { let resolve; let reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; };

test("file upload: the file shows at once, reports progress, and Cancel takes it out", async () => {
  const store = createResourceStore({ uploads: [], progress: {} });
  const setProgress = (id, fraction) => store.update("progress", (all = {}) => ({ ...all, [id]: fraction }));
  const sendFile = (input, { signal, onProgress }) => new Promise((resolve, reject) => {
    let loaded = 0;
    const timer = setInterval(() => {
      loaded += 1;
      onProgress(loaded / 4);
      if (loaded === 4) { clearInterval(timer); resolve({ url: `/files/${input.name}` }); }
    }, 5);
    signal.addEventListener("abort", () => { clearInterval(timer); reject(new DOMException("Upload cancelled", "AbortError")); }, { once: true });
  });
  const uploadFile = createFlow({
    name: "uploadFile",
    concurrency: { mode: "drop", key: (input) => input.id },
    action: async (input, { signal }) => ({ id: input.id, ...(await sendFile(input, { signal, onProgress: (fraction) => setProgress(input.id, fraction) })) }),
    optimistic: {
      target: "uploads",
      apply: (uploads, input) => [...uploads, { id: input.id, name: input.name, pending: true }],
      onSuccess: (uploads, result) => uploads.map((upload) => (upload.id === result.id ? { ...upload, url: result.url, pending: false } : upload)),
    },
  });

  const done = runFlow(uploadFile, { id: "a", name: "cat.png" }, { store });
  assert.deepEqual(store.get("uploads"), [{ id: "a", name: "cat.png", pending: true }]);

  const cancel = new AbortController();
  const cancelled = runFlow(uploadFile, { id: "b", name: "dog.png" }, { store, signal: cancel.signal });
  await sleep(12);
  assert.ok(store.get("progress").b > 0, "progress arrives while uploading");
  cancel.abort();

  assert.equal((await cancelled).status, "cancelled");
  assert.equal((await done).status, "success");
  assert.deepEqual(store.get("uploads"), [{ id: "a", name: "cat.png", pending: false, url: "/files/cat.png" }]);
  assert.equal(store.get("progress").a, 1);
});

test("infinite list: a change shows on the page that holds the item and survives the next page loading", async () => {
  const queryClient = new QueryClient();
  const key = ["todos", "infinite"];
  queryClient.setQueryData(key, { pages: [{ items: [{ id: "1", title: "Milk" }] }, { items: [{ id: "2", title: "Eggs" }] }], pageParams: [0, 1] });
  const store = createQueryCacheStore(queryClient);
  const mapItems = (data, change) => data && { ...data, pages: data.pages.map((page, index) => ({ ...page, items: change(page.items, index) })) };
  const server = deferred();
  const renameTodo = createFlow({
    name: "renameTodo",
    action: () => server.promise,
    optimistic: { target: queryTarget(key), apply: (data, input) => mapItems(data, (items) => items.map((todo) => (todo.id === input.id ? { ...todo, title: input.title } : todo))) },
  });
  const createTodo = createFlow({
    name: "createTodo",
    action: async (input) => input,
    optimistic: { target: queryTarget(key), apply: (data, input) => mapItems(data, (items, index) => (index === 0 ? [input, ...items] : items)) },
  });

  const run = runFlow(renameTodo, { id: "2", title: "Free-range eggs" }, { store });
  assert.equal(queryClient.getQueryData(key).pages[1].items[0].title, "Free-range eggs");

  // fetchNextPage while the rename is in flight: the server's data still has the old title.
  queryClient.setQueryData(key, (data) => ({ pages: [...data.pages.slice(0, 1), { items: [{ id: "2", title: "Eggs" }] }, { items: [{ id: "3", title: "Oats" }] }], pageParams: [0, 1, 2] }));
  assert.deepEqual(queryClient.getQueryData(key).pages.map((page) => page.items.map((todo) => todo.title)), [["Milk"], ["Free-range eggs"], ["Oats"]]);

  server.reject(new Error("500"));
  assert.equal((await run).status, "error");
  assert.equal(queryClient.getQueryData(key).pages[1].items[0].title, "Eggs", "rolled back, the third page kept");

  await runFlow(createTodo, { id: "4", title: "Tea" }, { store });
  assert.deepEqual(queryClient.getQueryData(key).pages[0].items.map((todo) => todo.id), ["4", "1"]);
  store.dispose();
});

test("autosave: many keystrokes are one request; offline they are one outbox entry", async () => {
  const saved = [];
  let online = true;
  const store = createResourceStore({ draft: { id: "d1", title: "", body: "" } });
  const events = createMutationEventStore();
  const saveDraft = createFlow({
    name: "saveDraft",
    action: async (change) => {
      if (!online) throw new TypeError("Failed to fetch");
      saved.push(change);
      return change;
    },
    coalesce: { key: (change) => change.id, merge: (earlier, later) => ({ ...earlier, ...later }), delayMs: 30, maxWaitMs: 500 },
    optimistic: { target: "draft", apply: (draft, change) => ({ ...draft, ...change }) },
  });
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [saveDraft], events, store });

  const runs = ["H", "He", "Hel", "Hell", "Hello"].map((body, index) => runFlow(saveDraft, { id: "d1", body, ...(index === 0 ? { title: "Greeting" } : {}) }, { store, events, outbox }));
  assert.equal(store.get("draft").body, "Hello", "every keystroke shows at once");
  await Promise.all(runs);
  assert.deepEqual(saved, [{ id: "d1", title: "Greeting", body: "Hello" }]);

  online = false;
  const offline = await Promise.all(["Hello w", "Hello world"].map((body) => runFlow(saveDraft, { id: "d1", body }, { store, events, outbox })));
  assert.ok(offline.every((run) => run.queued));
  const entries = await outbox.refresh();
  assert.equal(entries.length, 1);
  assert.equal(store.get("draft").body, "Hello world", "kept on screen while queued");

  online = true;
  await outbox.flush({ force: true });
  assert.deepEqual(saved.at(-1), { id: "d1", body: "Hello world" });
});

function createPayment() {
  const log = [];
  let charges = 0;
  const gateway = {
    charged: new Map(),
    async charge(amountCents, key) {
      if (amountCents === 666) return { declined: "Insufficient funds" };
      if (!this.charged.has(key)) { charges += 1; this.charged.set(key, `ch_${charges}`); log.push(`charge ${amountCents}`); }
      return { id: this.charged.get(key) };
    },
    async refund(chargeId) { log.push(`refund ${chargeId}`); },
  };
  const orders = {
    failConfirm: false,
    async reserve(orderId) { log.push(`reserve ${orderId}`); },
    async release(orderId) { log.push(`release ${orderId}`); },
    async markPaid(orderId) { if (this.failConfirm) throw new Error("db down"); log.push(`paid ${orderId}`); },
  };
  const saga = defineSaga({
    name: "pay",
    steps: [
      { name: "reserve", run: ({ input }) => orders.reserve(input.orderId), compensate: ({ input }) => orders.release(input.orderId) },
      {
        name: "charge",
        run: async ({ input }) => {
          const charge = await gateway.charge(input.amountCents, input.mutationId);
          return "declined" in charge ? actionFailure({ code: "card_declined", message: charge.declined }) : charge.id;
        },
        compensate: ({ results }) => gateway.refund(results.charge),
      },
      { name: "confirm", run: async ({ input, results }) => { await orders.markPaid(input.orderId, results.charge); return { orderId: input.orderId, chargeId: results.charge }; } },
    ],
  });
  const runCheckout = createSagaRunner(saga);
  const payAction = createMutationAction(
    defineMutation({ name: "pay" }),
    async (input, context) => runCheckout({ ...input, mutationId: context.mutationId }, { mutationId: context.mutationId }),
    { revalidateTag: () => {} },
    { idempotency: { store: createMemoryIdempotencyStore() } },
  );
  return { log, gateway, orders, payAction, charges: () => charges };
}

test("payment: a lost answer is retried with the same mutation id and charges once; a double click is dropped", async () => {
  const { log, payAction, charges } = createPayment();
  let lose = true;
  const payFlow = createFlow({
    name: "pay",
    action: async (input, context) => {
      const answer = await payAction(input, { mutationId: context.mutationId, flowId: context.flowId, attempt: context.attempt });
      if (lose) { lose = false; throw new TypeError("Failed to fetch"); } // the answer is lost on the way back
      return answer;
    },
    concurrency: { mode: "drop", key: (input) => input.orderId, tabs: true },
  });

  const [first, second] = await Promise.all([
    runFlow(payFlow, { orderId: "o1", amountCents: 1200 }, { retries: 2 }),
    runFlow(payFlow, { orderId: "o1", amountCents: 1200 }, { retries: 2 }),
  ]);

  assert.equal(first.status, "success");
  assert.equal(first.attempts, 2);
  assert.equal(second.status, "cancelled", "the double click is dropped");
  assert.ok(isMutationSkippedError(second.error));
  assert.equal(charges(), 1);
  assert.deepEqual(log, ["reserve o1", "charge 1200", "paid o1"]);
});

test("payment: a declined card releases the order; a failure after the charge refunds it", async () => {
  const { log, orders, payAction } = createPayment();
  const declined = await payAction({ orderId: "o2", amountCents: 666 }, { mutationId: "m-2", flowId: "f", attempt: 1 });
  assert.equal(declined.code, "card_declined");
  assert.deepEqual(log, ["reserve o2", "release o2"]);

  log.length = 0;
  orders.failConfirm = true;
  const failed = await payAction({ orderId: "o3", amountCents: 900 }, { mutationId: "m-3", flowId: "f", attempt: 1 });
  assert.equal(failed.code, "saga_failed");
  assert.deepEqual(log, ["reserve o3", "charge 900", "refund ch_1", "release o3"]);
});

test("from TanStack useMutation: a failed change rolls back alone, not the snapshot of the whole list", async () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(["todos"], [{ id: "1", done: false }, { id: "2", done: false }]);
  const store = createQueryCacheStore(queryClient);
  const answers = { 1: deferred(), 2: deferred() };
  const toggleTodo = createFlow({
    name: "toggleTodo",
    action: (input) => answers[input.id].promise,
    concurrency: { mode: "latest", key: (input) => input.id },
    optimistic: { target: queryTarget(["todos"]), apply: (todos = [], input) => todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)) },
  });

  const first = runFlow(toggleTodo, { id: "1", done: true }, { store });
  const second = runFlow(toggleTodo, { id: "2", done: true }, { store });
  answers[1].reject(new Error("500"));
  answers[2].resolve({ id: "2", done: true });
  await Promise.all([first, second]);

  // onMutate's snapshot, restored in onError, would have undone todo 2 as well.
  assert.deepEqual(queryClient.getQueryData(["todos"]), [{ id: "1", done: false }, { id: "2", done: true }]);
  store.dispose();
});

test("from next-safe-action: the action stays, its errors become NextSafeActionError", async () => {
  const store = createResourceStore({ todos: [{ id: "1", title: "Milk" }] });
  const safeAction = async (input) => (input.title ? { data: { id: input.id, title: input.title } } : { validationErrors: { title: { _errors: ["Required"] } } });
  const renameTodo = createNextSafeActionFlow({
    name: "renameTodo",
    action: safeAction,
    optimistic: { target: "todos", apply: (todos, input) => todos.map((todo) => (todo.id === input.id ? { ...todo, title: input.title } : todo)) },
  });

  const ok = await runFlow(renameTodo, { id: "1", title: "Oat milk" }, { store });
  assert.deepEqual(ok.data, { id: "1", title: "Oat milk" });

  const invalid = await runFlow(renameTodo, { id: "1", title: "" }, { store });
  assert.equal(invalid.status, "error");
  assert.ok(isNextSafeActionError(invalid.error));
  assert.equal(store.get("todos")[0].title, "Oat milk", "rolled back to the confirmed title");
});
