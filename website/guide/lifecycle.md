# How a Run Works

A run is one execution of a flow with one input: `runFlow(flow, input, options)`, or `run(input)` from `useFlow`, `useOptimisticFlow` and `useFlowForm`. This page follows a run from the click to the refreshed page. Every step emits an event to the event store, so devtools, `useMutationState`, OpenTelemetry, Sentry and recordings all see the same story.

## Two ids

| Id | Identifies | Same for retries? | Used by |
|---|---|---|---|
| `flowId` | this run in this page | yes | events, devtools, `cancel(flowId)`, optimistic layers |
| `mutationId` | the change sent to the server | yes, and after a reload too | `idempotency` on the server, the outbox, realtime echo suppression, sagas |

Pass your own `mutationId` (e.g. from a form's hidden field) to make a submit idempotent across page loads.

## Phase 1: preparation

Nothing has reached the server yet.

1. **Concurrency check.** The flow's `concurrency` resolves to a mode and a key. In `"drop"` mode, a run whose key is busy (in this page, or in another tab with `tabs: true`) ends at once as *cancelled*, with a `MutationSkippedError`. Nothing is shown.
2. **`beforeRun`** runs, if the flow has it. It may throw to stop the run.
3. **`flow:start`** is emitted.
4. **Optimistic update.** `optimistic.apply` runs and its result is shown: as a layer of the resource store (`createResourceStore`), as React state (`useOptimisticFlow`), or through `applyOptimistic`. `flow:optimistic-applied`.
5. **Outbox journal.** With an outbox, the run is written to storage before anything is sent, so it survives a reload from here on.
6. **Undo window.** With `undo: { delayMs }`, the run waits (`flow:undo-window`); `cancel()` in that time ends it without a request.
7. **Temporary ids.** If the input holds the temporary id of an item still being created (`createTempId`), the run waits until that create has its real id and sends the real one. If the create failed, this run fails with a `DependencyError`.
8. **Coalescing.** With `coalesce`, runs started in quick succession join one run; it waits until the input is quiet (`delayMs`, at most `maxWaitMs`) and sends the merged input once.

## Phase 2: the action

Only this phase is retried and rolled back.

1. **Turn.** In `"queue"` and `"latest"` mode, the action waits for its turn (the optimistic state is already shown). `"latest"` cancels the older run of the same key.
2. **Attempt.** The action is called with `{ flowId, mutationId, attempt, signal, traceparent }`, through the flow's `middleware`, and through an installed fault injector in development.
3. **Outcome.**
   - A **result**: phase 3.
   - An **answer that is a failure** — `actionFailure(...)`, a validation error, a conflict, `forbidden`, `rate_limited` — becomes a `FlowActionError`. It is *never retried*: it would fail the same way again.
   - **No answer** — a network error, a 5xx, a timeout: retried up to `retries` times (`flow:retrying`). After the last attempt, a run with an outbox ends as *queued* (`flow:queued`, `queued: true`) and is sent again later with the same `mutationId`; without one it fails.
   - **Cancelled** — `cancel()`, an abort signal, or a newer run in `"latest"` mode: `flow:cancelled`.
4. **Rollback.** On failure or cancel, the run's own optimistic layer is removed (`flow:rolled-back`). Layers of other runs stay.

## Phase 3: after success

The change is on the server now, so nothing here is retried or rolled back. If a step throws, the run reports `status: "error"` but keeps `data`.

1. **Contract.** `invalidate` and `consistency` resolve to the invalidations the server applied (the client reports them; the server action applied them).
2. **Commit.** The optimistic layer is folded into the confirmed value, and `reconcile.onSuccess` (or `optimistic.onSuccess`) writes the server's result over it. `flow:reconciled`.
3. **Temporary id.** A create with `tempId` records its real id, and runs waiting for it go on.
4. **Hooks.** `onSuccess`, with the result and the run (`flowId`, `attempt`, `meta`, `invalidations`). An error it throws fails the run.
5. **`flow:success`**, then `onSettled`.
6. **Callbacks of the hook.** When the run came from `useFlow`, `useOptimisticFlow` or `useFlowForm` and the component is still mounted: the `onSuccess` / `onError` / `onSettled` given to the hook, then those given to `run`. They are for the UI (a toast, navigation); an error they throw is logged and does not change the result.

On the server, the action wrapper (`createMutationAction`, `withFlowContract`, `createMutationHandler`) does its own steps in this order: rate limit, idempotency claim (or replay of a stored answer), schema validation, `authorize`, `precondition`, the handler, the contract (`revalidateTag` / `updateTag` / `revalidatePath`), `broadcast` to other users, the audit entry.

## The result

```ts
const result = await runFlow(renameTodoFlow, input, { store, events });

result.status;      // "success" | "error" | "cancelled"
result.data;        // the server's result, also when a phase-3 step failed
result.error;       // a FlowActionError for answers, the thrown error otherwise
result.attempts;    // how many times the action was called
result.rolledBack;  // the optimistic update was taken away
result.queued;      // the outbox will send it again
result.invalidations;
```

## Events

| Event | When |
|---|---|
| `flow:start` | the run starts (after `beforeRun`) |
| `flow:optimistic-applied` | the optimistic update is shown |
| `flow:undo-window` | the run waits for its undo window; carries `undoUntil` |
| `flow:retrying` | an attempt failed without an answer and is retried |
| `flow:queued` | the outbox keeps the run to send it later |
| `flow:success` | the run succeeded; carries the result and invalidations |
| `flow:error` | the run failed |
| `flow:cancelled` | the run was cancelled or skipped |
| `flow:rolled-back` | the optimistic update was taken away |
| `flow:reconciled` | the server's result was written to the store |

Every event has `flowName`, `flowId`, `mutationId`, `attempt`, `stage`, `timestamp`, `meta` and, for runs of other tabs, `origin`.
