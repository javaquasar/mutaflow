# Roadmap

Where Mutaflow goes after 0.3: features that solve real mutation problems in Next.js App Router apps and that neither `next-safe-action`, TanStack Query nor React itself handle out of the box. Ordered by priority.

## 1. Concurrency per mutation key (done, unreleased)

**Problem.** Every run reaches the server. Next.js sends the Server Actions of a page one at a time, so they do not race, but they pile up: a double click creates two todos, four quick clicks on a checkbox are four calls in a row, and an autosave field sends one call per keystroke, each waiting for the one before.

**Feature.** A `concurrency` option on the flow, optionally per key:

```ts
createFlow({
  action: toggleTodoAction,
  concurrency: { mode: "latest", key: (input) => input.id },
});
```

| Mode | Behavior | For |
|---|---|---|
| `"parallel"` (default) | every run starts at once, as today | independent mutations |
| `"latest"` | while one run is in flight, only the newest waiting run is kept | quick toggles, autosave, search-as-you-type filters |
| `"drop"` | a run is ignored while one with the same key is in flight | double submits, "Pay" buttons |
| `"queue"` | runs with the same key reach the action one after another, in order | actions that are not Server Actions and must not overlap |

A Server Action cannot be stopped once it was sent, so no mode aborts a call in flight: a run is only held back or skipped before its call starts. Skipped runs end as `cancelled` with a `MutationSkippedError`, and their optimistic state is rolled back.

**Others.** TanStack Query has `scope` (serial only, no keys from input, no drop or latest). `next-safe-action` and React have nothing.

## 2. Idempotent retries (done, unreleased)

**Problem.** A retry after a network timeout can repeat a mutation that already happened on the server: two orders, two payments.

**Feature.** The flow sends a stable mutation id with every attempt. `createMutationAction(mutation, handler, bindings, { idempotency: { store } })` remembers the result per id and returns it for a repeated id without running the handler again. The store is pluggable (memory for development, Redis or the database in production), and `scope` keeps the ids of one user apart from another's.

**Others.** None of them has it built in.

## 3. Undo window (done, unreleased)

**Problem.** "Deleted. Undo" needs the mutation to wait before it reaches the server, while the UI already shows the result.

**Feature.** `undo: { delayMs: 5000 }` applies the optimistic state at once and holds the server call; `cancel(flowId)` within the window undoes it without a request. `useMutationState` reports which runs are still `undoable`, for the toast.

**Others.** None of them has it built in.

## 4. Mutation state anywhere (done, unreleased)

**Problem.** A spinner on a list row or a "Saving…" badge in the header needs to know whether some mutation is in flight, far from the component that started it.

**Feature.** `useMutationState(flow, { events, key })` reads the pending runs and the latest outcome of a flow, or of one key, from the event store. `key` reuses the flow's concurrency key; `match` filters by input. `getMutationState` gives the same summary outside React.

**Others.** TanStack Query has `useMutationState`. `next-safe-action` does not.

## 5. One trace from the browser to the server (done, unreleased)

**Problem.** The client span and the server span of a mutation are separate traces unless the browser is instrumented.

**Feature.** The flow forwards the trace context with the call, and `createMutationAction` continues it (`continueTrace: { trace, context }`), so one mutation is one trace. Without `continueTrace` the server span links to the client span.

## Later

- Stable `defineMutation` and 1.0: freeze the public API and the `actionFailure` protocol.
- A documentation site with recipes, and a live demo.
