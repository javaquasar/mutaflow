# @mutaflow/testkit

Testing helpers for Mutaflow: assertions on events, optimistic state, rollbacks and cache invalidation, race fuzzing, recording replay and contract coverage.

## Install

```bash
npm install mutaflow @mutaflow/testkit
```

## What it provides

- `createTestStore(...)`
- `runFlowAndCollectEvents(...)`
- `recordFlow(...)`
- `expectEvents(...)`
- `expectResource(...)`
- `expectInvalidations(...)`
- `expectConsistency(...)`
- `expectSummary(...)`
- `expectOptimisticState(...)`
- `expectRollback(...)`
- `expectReconciled(...)`
- `createNextCacheRecorder(...)` and `expectNextCache(...)`: test what a server action invalidated, without Next.js
- `idempotencyStoreConformance(...)`: the checks every idempotency store must pass
- `checkContractCoverage(...)` and `expectContractCoverage(...)`: every read is refreshed by a mutation, and every invalidation reaches a read
- `replayRecording(...)` and `expectReplayToMatch(...)`: replay runs recorded in a page as a test
- `mutaflow-contracts`: a CLI that prints the read × mutation matrix and fails CI on gaps
- `fuzzRaces(...)` and `expectNoRaces(...)`: run mutations in many random orders of answers, failures and cancels, and check an invariant

## Example

```ts
import { optimistic } from "mutaflow";
import { createFlow } from "mutaflow";
import {
  createTestStore,
  expectConsistency,
  expectEvents,
  expectReconciled,
  runFlowAndCollectEvents,
} from "@mutaflow/testkit";

const flow = createFlow({
  name: "createTodo", // the outbox and the devtools find a flow by name
  action: async (input: { title: string }) => ({ id: `todo:${input.title}`, title: input.title }),
  optimistic: optimistic.insert({
    target: "todos:list",
    item: (input) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
  }),
  consistency: () => ({
    strategy: "immediate",
    readYourOwnWrites: true,
    invalidations: [{ kind: "tag", value: "todos.list" }],
  }),
  reconcile: {
    target: "todos:list",
    onSuccess: (current, result) =>
      (Array.isArray(current) ? current : []).map((todo) =>
        todo.id === `temp:${result.title}`
          ? { ...todo, id: result.id, pending: false }
          : todo,
      ),
  },
});

const testStore = createTestStore({
  "todos:list": [],
});

const run = await runFlowAndCollectEvents(flow, { title: "Ship" }, testStore);

expectEvents(run, ["flow:start", "flow:optimistic-applied", "flow:reconciled", "flow:success"]);
expectConsistency(run, { strategy: "immediate", readYourOwnWrites: true });
expectReconciled(run, "todos:list", [
  { id: "todo:Ship", title: "Ship", pending: false },
]);
```

## Testing Server Actions

`createNextCacheRecorder()` gives fake `next/cache` functions that record every call. Pass them to `createMutationAction`, `withFlowContract` or `applyFlowContract`:

```ts
import { createNextCacheRecorder, expectNextCache } from "@mutaflow/testkit";
import { createMutationAction } from "mutaflow/next/server";

const cache = createNextCacheRecorder();
const action = createMutationAction(createTodo, insertTodo, cache.bindings);

await action({ title: "Ship" });

expectNextCache(cache, {
  updatedTags: ["todos.list"],
  revalidatedPaths: ["/todos"],
});
```

- `cache.calls` lists every call in order, with the `revalidateTag` profile and the `revalidatePath` type.
- Lists left out of `expectNextCache` are not checked; pass `[]` to expect none.
- `createNextCacheRecorder({ updateTag: false })` acts like Next.js 15, which has no `updateTag`.

### Idempotency of an action

The client sends `mutationId` as the second argument of the action. In a test, pass that context yourself: the same id twice runs the handler once, and the same id with another input is refused:

```ts
import { isActionFailure } from "mutaflow";
import { createMemoryIdempotencyStore, createMutationAction } from "mutaflow/next/server";

let charges = 0;
const pay = createMutationAction(payOrder, async (input) => (charges++, { id: input.id, paid: true }), cache.bindings, {
  idempotency: { store: createMemoryIdempotencyStore() },
});

const context = { flowId: "flow-1", mutationId: "m-1", attempt: 1 };
await pay({ id: "1" }, context);
await pay({ id: "1" }, { ...context, attempt: 2 }); // a retry: answered from the store
assert.equal(charges, 1);

const reused = await pay({ id: "2" }, context);
assert.ok(isActionFailure(reused) && reused.code === "idempotency_key_reused");
```

## Checking an Idempotency Store

`idempotencyStoreConformance(createStore)` returns the checks every `IdempotencyStore` must pass: an atomic `claim` (of 25 concurrent claims, one wins), records that round-trip, `release`, and TTLs. Run them with your test runner against your own store, e.g. one over a database table:

```ts
import test from "node:test";
import { idempotencyStoreConformance } from "@mutaflow/testkit";

for (const check of idempotencyStoreConformance(() => createPostgresIdempotencyStore(pool))) {
  test(check.name, check.run);
}
```

- `shortTtlMs` (default 300) is the TTL the expiry checks wait out; raise it for a store with a coarse clock.
- The keys start with `keyPrefix` (random by default), so the checks can run against a shared server.
- The stores in `mutaflow/next/server` and `mutaflow/redis` pass the same checks in this repository's CI.

## Checking Cache Coverage

`checkContractCoverage` resolves the contract of each mutation with a sample input and result, and matches the tags and paths against the reads of the app:

```ts
import { checkContractCoverage, expectContractCoverage } from "@mutaflow/testkit";

const report = checkContractCoverage({
  reads: {
    "todo list": [registry.tags.todos.list()],
    "todo page": [registry.tags.todos.byId("t1"), registry.paths.todos.byId("t1")],
  },
  mutations: [
    { mutation: createTodo, input: { title: "x" }, result: { id: "t1" } },
    { mutation: renameTodo, input: { id: "t1", title: "y" }, result: { id: "t1" } },
    { flow: toggleTodoFlow, input: { id: "t1" }, result: { id: "t1" } },
  ],
});

expectContractCoverage(report); // or: expectContractCoverage(report, { staleReads: ["todo count"] })
console.log(report.toMarkdown()); // a read × mutation matrix for the docs
```

It fails on:

- a stale read: no mutation refreshes it, so the page shows old data until it expires;
- an unused invalidation: a mutation invalidates a tag or path no read uses, often a typo;
- a silent mutation: it invalidates nothing.

Allow the ones you mean with the options. Use the same sample ids in reads and mutations, so `byId("t1")` matches.

## Replaying a Recording

Export a recording from devtools (**Export recording**) or with `createRecording(events)` from `mutaflow`, and replay it in a test. The runs start, their actions answer and they are cancelled in the recorded order, with the recorded results and errors; the real action is not called:

```ts
import { createResourceStore } from "mutaflow";
import { expectReplayToMatch, replayRecording } from "@mutaflow/testkit";
import recording from "./fixtures/lost-update.json";

test("a late answer does not overwrite a newer title", async () => {
  const replay = await replayRecording(recording, {
    flows: [renameTodoFlow],
    store: createResourceStore({ "todo:t1": { id: "t1", title: "Milk", version: 1 } }),
  });

  expectReplayToMatch(replay); // each run emits the recorded events
  assert.equal(replay.store.get("todo:t1").title, "Soy milk");
});
```

- `replay.runs` has each run's recorded and replayed events and its result; `replay.differences` says how they differ.
- Change the flow (say, `concurrency: "queue"`) and replay again to check a fix against the recorded race.
- `actions: { renameTodo: fakeServer }` calls a function of yours instead of answering with the recorded results.
- Undo windows are shortened to 1 ms, and the replay takes no Web Locks.

## Contract Matrix in CI

`mutaflow-contracts` runs `checkContractCoverage` from the command line: it prints which reads each mutation refreshes and exits with 1 when a read is never refreshed, an invalidation reaches no read, or a mutation invalidates nothing. Describe the app in `mutaflow.contracts.mjs`:

```js
// mutaflow.contracts.mjs
import { todoTags } from "./lib/tags.js";
import { createTodo, renameTodo, deleteTodo } from "./lib/mutations.js";

export default {
  reads: {
    "todo list": [todoTags.todos.list()],
    "todo page": [todoTags.todos.byId("t1")],
  },
  mutations: [
    { mutation: createTodo, input: { title: "x" }, result: { id: "t1", title: "x" } },
    { mutation: renameTodo, input: { id: "t1", title: "y" }, result: { id: "t1", title: "y" } },
    { mutation: deleteTodo, input: { id: "t1" }, result: { id: "t1" } },
  ],
  // Known exceptions:
  allow: { staleReads: ["changelog"] },
};
```

```bash
npx mutaflow-contracts
```

```text
Read       createTodo  renameTodo  deleteTodo
---------------------------------------------
todo list  ✓           ·           ✓
todo page  ✓           ✓           ✓

Every read is refreshed by a mutation (2 reads, 3 mutations).
```

- `npx mutaflow-contracts path/to/config.mjs` for another file. The default export may be a function (async too) that returns the config.
- `--markdown` prints the matrix as a Markdown table, e.g. for a PR comment; `--json` prints the whole report.
- Exit codes: 0 when there are no gaps, 1 with gaps, 2 when the config cannot be loaded. The config is plain JavaScript; for TypeScript modules run it with a loader, e.g. `npx tsx node_modules/@mutaflow/testkit/dist/cli.js`.
- In code: `runContractCli(args, { cwd, stdout, stderr })` and `formatCoverageMatrix(report)` from `@mutaflow/testkit/contracts`.

## Fuzzing Races

A lost update needs a rare order: an older answer that lands after a newer one, a cancel between the request and the answer. `fuzzRaces` runs the same mutations hundreds of times, each time in another order, against a fake server, and checks an invariant after every case:

```ts
import { createResourceStore } from "mutaflow";
import { expectNoRaces, fuzzRaces } from "@mutaflow/testkit";

let db: { title: string; version: number };

test("the screen ends with the title the server has", async () => {
  const result = await fuzzRaces({
    // A fresh world for every case: the client store and the server.
    setup: () => {
      db = { title: "Milk", version: 1 };
      return {
        store: createResourceStore({ todo: { ...db } }),
        server: {
          // Runs when the request arrives; the answer comes back later, in a random order.
          renameTodo: (input) => (db = { title: input.title, version: db.version + 1 }),
        },
      };
    },
    // The runs of one case, from a seeded random source.
    operations: (random) => Array.from({ length: random.int(2, 4) }, () => ({
      flow: renameTodoFlow,
      input: { title: random.pick(["Oat milk", "Soy milk", "Rice milk"]) },
    })),
    invariant: ({ store }) => assert.equal(store.get("todo").title, db.title),
    iterations: 200,
    faults: { lostResponse: 0.05, networkError: 0.05, cancel: 0.05 },
  });

  expectNoRaces(result);
});
```

With `renameTodoFlow` in the default `parallel` mode this fails in a few cases: two renames are sent, the server saves the second, and the answer of the first comes back last and is shown. `concurrency: "queue"` (or `"latest"`) makes it pass.

- Each case starts its runs one after another. Between the starts, the server answers runs in flight in a random order. With `faults`, requests fail before they reach the server (`networkError`), the server saves a change but the answer is lost (`lostResponse`), and runs are cancelled (`cancel`). Runs are not retried.
- The invariant throws (`assert`) or returns `false` to fail a case.
- The first failing case is shrunk: runs are dropped while it still fails. `result.failure` has the `seed` (repeat it with `{ seed, iterations: 1 }`), the `steps` (`start #0 renameTodo {...}`, `answer #1`, `cancel #0`), the `operations` and a `recording`. Save `JSON.stringify(failure.recording)` as a fixture and replay it with `replayRecording` once the bug is fixed.
- Timers (coalescing, undo windows) still run in real time; the fuzzer waits for them.

## Status

This is an early test helper package for the current Mutaflow runtime.
