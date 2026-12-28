# Migrating from TanStack Query `useMutation`

Keep your queries. Each `useMutation` with `onMutate` / `onError` / `onSettled` becomes one flow, and the query cache becomes the store (`mutaflow/query`).

| TanStack `useMutation` | mutaflow |
|---|---|
| `mutationFn` | `action` |
| `onMutate`: cancel queries, snapshot, `setQueryData` | `optimistic: { target: queryTarget(key), apply }` |
| `setQueriesData`, or several `setQueryData` calls | `target: queriesTarget(prefix)`, and `optimistic.also` for other queries ([recipe](../recipes/several-queries.md)) |
| `onError`: restore the snapshot | automatic: only this change is removed |
| `onSuccess`: `setQueryData` with the result | `optimistic.onSuccess` or `reconcile` |
| `onSettled`: `invalidateQueries` | `invalidate: [...]` with `invalidateQueriesOnSuccess(events, queryClient)` |
| `retry` | `retries` (with the same mutation id each time) |
| `mutation.mutate(input)` / `mutateAsync` | `flow.run(input)` from `useFlow` (returns the run) |
| `onSuccess` / `onError` for the UI (toast, navigate), in `useMutation` or `mutate(input, { onSuccess })` | the same callbacks in `useFlow(flow, { onSuccess })` or `run(input, { onSuccess })` |
| `isPending`, `error`, `data` | `pending`, `error`, `lastResult` |
| `useMutationState` / `useIsMutating` | `useMutationState(flow, { events })` |
| `scope` (serial mutations) | `concurrency: "queue"`, or `{ mode, key }` per item |

Before:

```ts
import { useMutation, useQueryClient } from "@tanstack/react-query";

const queryClient = useQueryClient();
useMutation({
  mutationFn: toggleTodoAction,
  onMutate: async (input: { id: string; done: boolean }) => {
    await queryClient.cancelQueries({ queryKey: ["todos"] });
    const previous = queryClient.getQueryData<Todo[]>(["todos"]);
    queryClient.setQueryData<Todo[]>(["todos"], (todos = []) => todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)));
    return { previous };
  },
  onError: (_error, _input, context) => queryClient.setQueryData(["todos"], context?.previous),
  onSettled: () => queryClient.invalidateQueries({ queryKey: ["todos"] }),
});
```

After:

```ts
const store = createQueryCacheStore(queryClient);
invalidateQueriesOnSuccess(events, queryClient);

export const toggleTodo = createFlow({
  name: "toggleTodo",
  action: toggleTodoAction,
  concurrency: { mode: "latest", key: (input) => input.id },
  optimistic: { target: queryTarget<Todo[]>(["todos"]), apply: (todos = [], input) => todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)) },
  invalidate: [{ kind: "tag", value: "todos" }],
});

const toggle = useFlow(toggleTodo, { store, events, retries: 1 });
```

What changes for users:

- **Concurrent changes roll back one by one.** The snapshot that `onError` restores also undoes every change made after it. A layer removes only its own change.
- **A refetch during a change** does not make the item flicker back: the change is applied to the new data too.
- **Retries are safe** with a server that keeps mutation ids (`createMutationAction` with `idempotency`).
- **Offline**, add an outbox and the change stays on screen until it is sent.

Migrate one mutation at a time: flows and `useMutation` share the same `QueryClient`. To see both side by side, run [examples/tanstack-query-app](../../examples/tanstack-query-app/README.md). The full example of this page is [examples/integrations/src/migrate/from-tanstack-mutation.tsx](../../examples/integrations/src/migrate/from-tanstack-mutation.tsx); `tests/recipes.test.mjs` runs it.
