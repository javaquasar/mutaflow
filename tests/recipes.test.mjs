// The recipes and migration guides in docs/recipes and docs/migration: each
// test imports the typed example the page links to (examples/integrations/
// src/recipes and src/migrate) and runs it, with a fake server.
import test from "node:test";
import assert from "node:assert/strict";

import { QueryClient } from "@tanstack/query-core";

import { isMutationSkippedError, runFlow } from "../packages/mutaflow/dist/index.js";
import { createMemoryOutboxStorage, createMutationOutbox } from "../packages/mutaflow/dist/outbox.js";
import { isNextSafeActionError } from "../packages/mutaflow/dist/next-safe-action.js";
import { createResourceStore } from "../packages/mutaflow/dist/index.js";
import { loadExample } from "./helpers/load-example.mjs";

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

test("file upload: the file shows at once, reports progress, and Cancel takes it out", async () => {
  const { createUploadFlow, store, uploadsKey, progressKey } = await loadExample("recipes/upload.ts");
  // dog.png stops after its first progress, so it is still uploading when it is cancelled.
  const dogProgress = deferred();
  const send = (file, { signal, onProgress }) =>
    new Promise((resolve, reject) => {
      let loaded = 0;
      const timer = setInterval(() => {
        loaded += 1;
        onProgress(loaded / 4);
        if (file.name === "dog.png") {
          clearInterval(timer);
          dogProgress.resolve();
          return;
        }
        if (loaded === 4) {
          clearInterval(timer);
          resolve({ url: `/files/${file.name}` });
        }
      }, 5);
      signal.addEventListener(
        "abort",
        () => {
          clearInterval(timer);
          reject(new DOMException("Upload cancelled", "AbortError"));
        },
        { once: true },
      );
    });
  const uploadFile = createUploadFlow(send);

  const done = runFlow(uploadFile, { id: "a", file: { name: "cat.png" } }, { store });
  assert.deepEqual(store.get(uploadsKey), [{ id: "a", name: "cat.png", pending: true }]);

  const cancel = new AbortController();
  const cancelled = runFlow(uploadFile, { id: "b", file: { name: "dog.png" } }, { store, signal: cancel.signal });
  await dogProgress.promise;
  assert.ok(store.get(progressKey).b > 0, "progress arrives while uploading");
  cancel.abort();

  assert.equal((await cancelled).status, "cancelled");
  assert.equal((await done).status, "success");
  assert.deepEqual(store.get(uploadsKey), [{ id: "a", name: "cat.png", pending: false, url: "/files/cat.png" }]);
  assert.equal(store.get(progressKey).a, 1);
});

test("infinite list: a change shows on the page that holds the item and survives the next page loading", async () => {
  const { createInfiniteTodoFlows, todosKey: key } = await loadExample("recipes/infinite-list.ts");
  const queryClient = new QueryClient();
  queryClient.setQueryData(key, {
    pages: [{ items: [{ id: "1", title: "Milk" }] }, { items: [{ id: "2", title: "Eggs" }] }],
    pageParams: [0, 1],
  });
  const server = deferred();
  const { store, renameTodo, createTodo } = createInfiniteTodoFlows(queryClient, {
    rename: () => server.promise,
    create: async (input) => input,
    remove: async () => {},
  });

  const run = runFlow(renameTodo, { id: "2", title: "Free-range eggs" }, { store });
  assert.equal(queryClient.getQueryData(key).pages[1].items[0].title, "Free-range eggs");

  // fetchNextPage while the rename is in flight: the server's data still has the old title.
  queryClient.setQueryData(key, (data) => ({
    pages: [...data.pages.slice(0, 1), { items: [{ id: "2", title: "Eggs" }] }, { items: [{ id: "3", title: "Oats" }] }],
    pageParams: [0, 1, 2],
  }));
  assert.deepEqual(
    queryClient.getQueryData(key).pages.map((page) => page.items.map((todo) => todo.title)),
    [["Milk"], ["Free-range eggs"], ["Oats"]],
  );

  server.reject(new Error("500"));
  assert.equal((await run).status, "error");
  assert.equal(queryClient.getQueryData(key).pages[1].items[0].title, "Eggs", "rolled back, the third page kept");

  await runFlow(createTodo, { id: "4", title: "Tea" }, { store });
  assert.deepEqual(
    queryClient.getQueryData(key).pages[0].items.map((todo) => todo.id),
    ["4", "1"],
  );
  store.dispose();
});

test("several queries: a tick shows in every list, on the item's page and in the counter, and a refusal takes it back", async () => {
  const { createTodoFlows, keys } = await loadExample("recipes/several-queries.ts");
  const queryClient = new QueryClient();
  const milk = { id: "1", title: "Milk", done: false };
  const eggs = { id: "2", title: "Eggs", done: false };
  queryClient.setQueryData(keys.list({}), [milk, eggs]);
  queryClient.setQueryData(keys.list({ done: false }), [milk, eggs]);
  queryClient.setQueryData(keys.item("1"), milk);
  queryClient.setQueryData(keys.openCount, 2);
  const server = deferred();
  const { store, setDone } = createTodoFlows(queryClient, { setDone: () => server.promise });
  const looks = () => [
    queryClient.getQueryData(keys.list({})).map((todo) => todo.done),
    queryClient.getQueryData(keys.list({ done: false })).map((todo) => todo.title),
    queryClient.getQueryData(keys.item("1")).done,
    queryClient.getQueryData(keys.openCount),
  ];

  const run = runFlow(setDone, { id: "1", done: true }, { store });
  assert.deepEqual(looks(), [[true, false], ["Eggs"], true, 1]);
  server.reject(new Error("500"));
  assert.equal((await run).status, "error");
  assert.deepEqual(looks(), [[false, false], ["Milk", "Eggs"], false, 2]);
  store.dispose();
});

test("autosave: many keystrokes are one request; offline they are one outbox entry", async () => {
  const { createSaveDraft, store, events } = await loadExample("recipes/autosave.ts");
  const saved = [];
  let online = true;
  const saveDraft = createSaveDraft(
    async (change) => {
      if (!online) throw new TypeError("Failed to fetch");
      saved.push(change);
      return change;
    },
    { delayMs: 30, maxWaitMs: 500 },
  );
  const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [saveDraft], events, store });

  const runs = ["H", "He", "Hel", "Hell", "Hello"].map((body, index) =>
    runFlow(saveDraft, { id: "d1", body, ...(index === 0 ? { title: "Greeting" } : {}) }, { store, events, outbox }),
  );
  assert.equal(store.get("draft").body, "Hello", "every keystroke shows at once");
  await Promise.all(runs);
  assert.deepEqual(saved, [{ id: "d1", title: "Greeting", body: "Hello" }]);

  online = false;
  const offline = await Promise.all(
    ["Hello w", "Hello world"].map((body) => runFlow(saveDraft, { id: "d1", body }, { store, events, outbox })),
  );
  assert.ok(offline.every((run) => run.queued));
  const entries = await outbox.refresh();
  assert.equal(entries.length, 1);
  assert.equal(store.get("draft").body, "Hello world", "kept on screen while queued");

  online = true;
  await outbox.flush({ force: true });
  assert.deepEqual(saved.at(-1), { id: "d1", body: "Hello world" });
});

async function createPayment() {
  const { createPayAction, createPayFlow } = await loadExample("recipes/payment.ts");
  const log = [];
  let charges = 0;
  const gateway = {
    charged: new Map(),
    async charge(amountCents, key) {
      if (amountCents === 666) return { declined: "Insufficient funds" };
      if (!this.charged.has(key)) {
        charges += 1;
        this.charged.set(key, `ch_${charges}`);
        log.push(`charge ${amountCents}`);
      }
      return { id: this.charged.get(key) };
    },
    async refund(chargeId) {
      log.push(`refund ${chargeId}`);
    },
  };
  const orders = {
    failConfirm: false,
    async reserve(orderId) {
      log.push(`reserve ${orderId}`);
    },
    async release(orderId) {
      log.push(`release ${orderId}`);
    },
    async markPaid(orderId) {
      if (this.failConfirm) throw new Error("db down");
      log.push(`paid ${orderId}`);
    },
  };
  return { log, gateway, orders, payAction: createPayAction(gateway, orders), createPayFlow, charges: () => charges };
}

test("payment: a lost answer is retried with the same mutation id and charges once; a double click is dropped", async () => {
  const { log, payAction, createPayFlow, charges } = await createPayment();
  let lose = true;
  const payFlow = createPayFlow(async (input, context) => {
    const answer = await payAction(input, context);
    if (lose) {
      lose = false;
      throw new TypeError("Failed to fetch");
    } // the answer is lost on the way back
    return answer;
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
  const { log, orders, payAction } = await createPayment();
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
  const { createToggleTodo, queryClient, store } = await loadExample("migrate/from-tanstack-mutation.tsx");
  queryClient.setQueryData(
    ["todos"],
    [
      { id: "1", done: false },
      { id: "2", done: false },
    ],
  );
  const answers = { 1: deferred(), 2: deferred() };
  const toggleTodo = createToggleTodo((input) => answers[input.id].promise);

  const first = runFlow(toggleTodo, { id: "1", done: true }, { store });
  const second = runFlow(toggleTodo, { id: "2", done: true }, { store });
  answers[1].reject(new Error("500"));
  answers[2].resolve({ id: "2", done: true });
  await Promise.all([first, second]);

  // onMutate's snapshot, restored in onError, would have undone todo 2 as well.
  assert.deepEqual(queryClient.getQueryData(["todos"]), [
    { id: "1", done: false },
    { id: "2", done: true },
  ]);
  store.dispose();
});

test("from next-safe-action: the action stays, its errors become NextSafeActionError", async () => {
  const { wrapSafeAction } = await loadExample("migrate/from-next-safe-action.ts");
  const store = createResourceStore({ todos: [{ id: "1", title: "Milk" }] });
  const safeAction = async (input) =>
    input.title ? { data: { id: input.id, title: input.title } } : { validationErrors: { title: { _errors: ["Required"] } } };
  const renameTodo = wrapSafeAction(safeAction);

  const ok = await runFlow(renameTodo, { id: "1", title: "Oat milk" }, { store });
  assert.deepEqual(ok.data, { id: "1", title: "Oat milk" });

  const invalid = await runFlow(renameTodo, { id: "1", title: "" }, { store });
  assert.equal(invalid.status, "error");
  assert.ok(isNextSafeActionError(invalid.error));
  assert.equal(store.get("todos")[0].title, "Oat milk", "rolled back to the confirmed title");
});

test("from next-safe-action, step 2: the createMutationAction version answers a retry from the store", async () => {
  const { renameTodoFlow } = await loadExample("migrate/from-next-safe-action.ts");
  const first = await runFlow(renameTodoFlow, { id: "1", title: "Oat milk" }, { mutationId: "m-1" });
  const again = await runFlow(renameTodoFlow, { id: "1", title: "Oat milk" }, { mutationId: "m-1" });
  assert.deepEqual(
    [first.data, again.data],
    [
      { id: "1", title: "Oat milk" },
      { id: "1", title: "Oat milk" },
    ],
  );
});
