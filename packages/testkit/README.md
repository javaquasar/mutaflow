# @mutaflow/testkit

Testing helpers for Mutaflow optimistic flows.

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
  action: async (input) => ({ id: `todo:${input.title}`, title: input.title }),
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

## Status

This is an early test helper package for the current Mutaflow runtime.
