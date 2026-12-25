# Mutaflow Concepts

## What Happens In Mutaflow

Mutaflow is not responsible for creating the server action itself. Its job is to describe what happens around a mutation after the action is invoked.

In practice, a flow keeps these concerns in one place:

- server action execution
- optimistic update
- rollback on failure
- reconcile on success
- invalidation and consistency policy
- lifecycle hooks and middleware
- events for devtools and tests

The shortest useful mental model is this:

> A Server Action changes data on the server, and Mutaflow describes the lifecycle of that change in the UI.

## Core Building Blocks

### 1. Action

This is the real server-side operation.

Examples:

- create a todo
- update a post
- delete a comment

An action returns either a result or an error.

### 2. Flow

A flow is a mutation lifecycle definition.

It answers questions such as:

- what should be shown optimistically
- how should failure roll back
- how should the optimistic item be replaced with the real result
- which tags or paths should be invalidated
- which events should be emitted to devtools

Give each flow a `name`. It is the `flowName` in events, devtools, OpenTelemetry spans and Sentry tags. Without it, the name comes from the adapter or the action function, and function names can be minified in production builds (an arrow function in `action:` is even named just `action`).

```ts
export const createTodoFlow = createFlow({ name: "createTodo", action: createTodoAction });
```

### 3. Optimistic State

Mutaflow can keep optimistic state in one of two places.

**React `useOptimistic` (recommended for Next.js App Router).** `useOptimisticFlow(flow, serverData)` layers `optimistic.apply` on top of data that comes from a Server Component. React drops the optimistic state when the run ends. On success, the revalidated server data already contains the real item. On failure, the data is unchanged. There is no store to hydrate and no `rollback` or `reconcile` to write. This relies on the Server Action revalidating that data, which a flow contract (`withFlowContract`) does. An action over HTTP does not: there, the `refresh` option of the hook loads the data again before the optimistic state goes.

**Resource store.** `createResourceStore` plus `useFlow(flow, { store })` keeps optimistic state in a Mutaflow-owned client store with explicit `rollback` and `reconcile`. Use it when the data does not come from Server Components, for example in client-only state or outside React.

Resource store keys are strings. Declare them with `defineResource` to give them a value type:

```ts nocheck
export const todosResource = defineResource<Todo[]>("todos:list");

store.get(todosResource);                  // Todo[] | undefined
optimistic.insert({ target: todosResource, item: (input) => ({ ... }) }); // item must be a Todo
reconcile: { target: todosResource, onSuccess: (current, result) => current.map(...) }, // current: Todo[]
```

The type flows into `store.get/set/update`, `useResource`, `optimistic.*`, `reconcile`, and testkit assertions. `useOptimisticFlow` checks that the state you pass matches the flow. Plain string keys still work and stay untyped.

Typical keys:

Examples:

- `todos:list`
- `posts:list`
- `post:123`

### 4. Event Store

This is the mutation event log.

It exists for:

- devtools
- analytics
- tests
- debugging retries, cancellation, rollback, and consistency behavior

The store keeps the latest 1000 events by default (`limit`). Sinks receive every event as it happens, so the same log can go to production monitoring:

```ts
import { trace } from "@opentelemetry/api";
import * as Sentry from "@sentry/nextjs";
import { createMutationEventStore } from "mutaflow";
import { createOpenTelemetrySink } from "mutaflow/otel";
import { createSentrySink } from "mutaflow/sentry";

export const events = createMutationEventStore({
  limit: 200,
  sinks: [
    createOpenTelemetrySink({ tracer: trace.getTracer("app") }),
    createSentrySink({ sentry: Sentry }),
  ],
});
```

- `mutaflow/otel` records each run as one span. The optimistic update, retries, rollback and reconcile become span events. The span carries the status, attempt count, duration, invalidations and consistency strategy, and a failed run sets the error status and records the exception.
- `mutaflow/sentry` adds a breadcrumb per event and captures failed runs as issues tagged with the flow name and stage. Cancellations are not captured, and `captureError` can filter the rest.
- A sink is any `(event) => void`. A sink that throws does not affect the flow; the error goes to `onSinkError`.
- `serializeMutationEvent(event)` turns an event into JSON for your own log. It keeps error messages, stacks and causes, which `JSON.stringify` drops.

The server side of a mutation can be traced too. Pass the same tracer to `withFlowContract` or `createMutationAction`:

```ts
"use server";
export const createTodoAction = createMutationAction(createTodo, insertTodo, { revalidateTag, updateTag, revalidatePath }, {
  tracer: trace.getTracer("app"),
});
```

- Each call becomes a span `mutaflow server <name>`, with the same `mutaflow.flow.name` as the client span, so the two can be found together.
- On success the span carries the consistency strategy and the tags and paths that went to `updateTag`, `revalidateTag` and `revalidatePath`. That is what the server applied, not only what the contract declared.
- An `actionFailure` (validation, conflict) is an expected outcome: the span gets `mutaflow.status = "failure"`, the failure code and the field names, without the error status. A thrown error sets the error status and records the exception.
- The span is started with `startActiveSpan`, so the database calls inside the handler are its children. With Next.js instrumentation (`instrumentation.ts`, `@vercel/otel`) it is a child of the request span.

### One Trace From The Browser To The Server

When the event store has `createOpenTelemetrySink`, the flow sends the W3C `traceparent` of the run's client span with the server action call (`defineMutation(...).client()` does; with `createServerActionAdapter` pass `forwardContext: true`). Retries send the same one, so all attempts land under one client span.

- By default the server span **links** to the client span and stays a child of the Next.js request span.
- With `continueTrace: { trace, context }` from `@opentelemetry/api`, the server span becomes a **child** of the client span, and the handler's own spans are below it: one mutation is one trace, from the click to the database. The span gets `mutaflow.trace.continued = true`.

```ts
"use server";
import { context, trace } from "@opentelemetry/api";

export const createTodoAction = createMutationAction(createTodo, insertTodo, bindings, {
  tracer: trace.getTracer("app"),
  continueTrace: { trace, context },
});
```

The trace id comes from the browser, like a `traceparent` request header. Malformed values are ignored. Turn on `continueTrace` where you accept client trace context; the link alone does not change the server's trace.

Neither SDK is a dependency of `mutaflow`: the sinks accept anything with the same shape as an OpenTelemetry `Tracer` or the Sentry SDK. Sinks and the serializer leave out `input` and `result` by default, because they often hold user data. Terminal events (`flow:success`, `flow:error`, `flow:cancelled`) carry `durationMs`.

## Lifecycle Overview

The main scenario is simple: the user starts a mutation, the UI updates optimistically right away, and then the state is either confirmed by the server or rolled back.

```mermaid
sequenceDiagram
    participant U as "User"
    participant UI as "React UI"
    participant F as "Mutaflow Flow"
    participant S as "Resource Store"
    participant A as "Server Action"
    participant E as "Event Store"

    U->>UI: Submit form / click button
    UI->>F: run(input)
    F->>E: flow:start
    F->>S: apply optimistic patch
    F->>E: flow:optimistic-applied
    F->>A: execute action

    alt success
        A-->>F: result
        F->>S: reconcile optimistic state with server result
        F->>E: flow:reconciled
        F->>E: flow:success
    else error
        A-->>F: error
        F->>S: rollback optimistic patch
        F->>E: flow:rolled-back
        F->>E: flow:error
    end
```

## How A Flow Connects To The UI

React components do not just read mutation status. They can also read the optimistic state itself.

- `useOptimisticFlow(flow, serverData)` controls mutation execution and returns `state`: the server data with in-flight optimistic updates applied
- `useFlow(...)` controls mutation execution against a resource store
- `useResource(...)` reads the current resource state from a store
- `useFlowState(...)` reads the current stage from the event stream
- `useMutationState(flow, { events, key })` reads whether a flow, or one key of it, has runs in flight and how the last run ended, in any component
- `useMutationEvents(...)` exposes raw events for debugging and devtools

The hooks that run a flow also take `onSuccess`, `onError` and `onSettled`, for the hook or for one `run`, to react in the UI when a run ends: a toast, navigation, `router.refresh()`.

```mermaid
flowchart LR
    UI["React component"] --> UOF["useOptimisticFlow(...)"]
    UI --> UF["useFlow(...)"]
    UI --> UR["useResource(...)"]
    UI --> UFS["useFlowState(...)"]
    UI --> UMS["useMutationState(...)"]
    UI --> UME["useMutationEvents(...)"]

    UOF --> FLOW["Flow runtime"]
    UOF --> REACT["React useOptimistic"]
    UF --> FLOW
    FLOW --> STORE["Resource store"]
    FLOW --> EVENTS["Event store"]
    UR --> STORE
    UFS --> EVENTS
    UMS --> EVENTS
    UME --> EVENTS
```

## Forms

`useFlowForm(flow, { parse, state })` runs a flow from `<form action>` through React `useActionState`:

```tsx
const todoSchema = z.object({ title: z.string().trim().min(1, "Title is required") });

function NewTodo({ todos }: { todos: Todo[] }) {
  const form = useFlowForm(createTodoFlow, { parse: formParser(todoSchema), state: todos, events });

  return (
    <form action={form.action}>
      <input name="title" defaultValue={form.values.title} />
      {form.fieldErrors.title?.map((message) => <p key={message}>{message}</p>)}
      <button disabled={form.pending}>Add</button>
      {form.state.map((todo) => <TodoRow key={todo.id} todo={todo} />)}
    </form>
  );
}
```

- `parse` turns `FormData` into the flow input. `formParser(schema)` builds it from any Standard Schema (zod, valibot, arktype), and the schema output must match the flow input. A plain function works too: throw `FlowFormValidationError` to reject the values.
- When `parse` rejects the values, the flow does not run and `fieldErrors` / `formErrors` are set.
- Validation errors from the action end up in the same fields. next-safe-action errors are mapped automatically in both the flattened and the formatted shape; `mapError` handles anything else.
- The mapping is `getFormErrors(error)` from `mutaflow`, exported for forms that do not use `useFlowForm` (react-hook-form, TanStack Form, your own): it gives `{ fieldErrors, formErrors }` for a server failure, a `FlowFormValidationError` or next-safe-action validation errors, and `undefined` for anything else. `getFormErrors(error, mutation)` types the field names.
- React resets the form after every submission. `values` holds the submitted text until the next success, so `defaultValue={form.values.title}` keeps what the user typed when it fails.
- With `state`, optimistic updates work like `useOptimisticFlow`. The result also has everything `useFlow` returns (`stage`, `cancel`, `error` and so on), and `formState.status` is `idle`, `invalid`, `success`, `error` or `cancelled`.

Submissions run one after another, like any `useActionState` action. The flow runs on the client, so by itself the form needs JavaScript. With `formAction` from `createFormAction` (mutaflow/next/server), it does not: until the page is hydrated, the form posts to that Server Action, which reads the form with the mutation's schema and calls the mutation's server action, and the page comes back with the result in `formState`. After hydration, submissions run the flow.

## Expected Failures From Server Actions

In production, Next.js replaces the message of an error thrown by a Server Action with a generic one. Field errors and messages such as "this title already exists" never reach the client that way. A Server Action should **return** expected failures instead:

```ts
"use server";
export const createTodoAction = withFlowContract(createTodoContract, async (input: CreateTodoInput) => {
  if (await titleExists(input.title)) {
    return actionFailure<CreateTodoInput>({ code: "conflict", fieldErrors: { title: ["Already exists"] } });
  }
  return insertTodo(input.title);
}, { revalidateTag, revalidatePath });
```

- `actionFailure(...)` is a plain serializable object. `fieldErrors` keys are checked against the input type.
- Deeper code can `throw new FlowActionError(...)` instead. `withFlowContract`, or `withActionFailures` without a contract, returns it as a failure. Other errors are rethrown.
- `withFlowContract` invalidates nothing for a failure.
- On the client, `runFlow` turns a returned failure into a `FlowActionError` with the same `code`, `fieldErrors` and `formErrors`. The run settles as an error and rolls back, and it is not retried, because the same input would fail the same way.
- The flow result type excludes the failure, so `result` stays `Todo` in `reconcile`, `redirect` and `data`.
- `useFlowForm` puts the failure in `fieldErrors` and `formErrors`. A failure with only a message becomes a form error.
- The Sentry sink adds a breadcrumb for expected failures but does not create an issue for them, unless `captureError: true`.
- A `defineMutation` mutation can declare its failure codes as the third type argument: `defineMutation<CreateTodoInput, Todo, "title_taken">`. Then `createMutationAction` accepts only those codes and mutaflow's own (`MutaflowFailureCode`) from the handler, and on the client `isFlowActionError(error, createTodo)` types `error.code` as that union, so a `switch` over it is checked. The codes are types only.

Throw an ordinary error for anything unexpected. It still settles the run as an error and reaches Sentry.

## Undo Window

A flow with `undo: { delayMs }` shows its optimistic update and then waits before it calls the action. Cancelling the run within that window rolls the update back, and nothing is sent to the server. The run emits `flow:undo-window` with `undoUntil`, and `useMutationState` reports `undoable` per run. See [Undo Window](FEATURES.md#undo-window).

## Retries Without Duplicates

A retry cannot tell whether the call before it failed before or after the mutation happened on the server. Every run has a random `mutationId`, the same for all its attempts. `defineMutation(...).client()` sends it to the server action, and `createMutationAction(..., { idempotency: { store } })` keeps the result per id: a repeated id gets the stored result, and the handler runs once. A failed call frees the id, so a retry runs again. See [Idempotent Retries](FEATURES.md#idempotent-retries).

## Concurrent Runs Of One Mutation

By default every run of a flow calls its action at once. Set `concurrency`, optionally per key, to decide which runs reach the server:

```ts
export const toggleTodoFlow = createFlow({
  name: "toggleTodo",
  action: createServerActionAdapter(toggleTodoAction),
  concurrency: { mode: "latest", key: (input) => input.id },
});
```

| Mode | What happens | Use it for |
|---|---|---|
| `"parallel"` (default) | every run calls its action at once | independent mutations |
| `"latest"` | one call at a time; of the runs waiting, only the newest is kept | toggles clicked quickly, autosave, filters as you type |
| `"drop"` | a run is skipped while one with the same key is in flight | double clicks on "Create" or "Pay" |
| `"queue"` | runs with the same key call the action one after another, in order | actions that are not Server Actions (`fetch`, route handlers) and must not overlap |

Next.js already sends the Server Actions of a page one at a time, in order. They never overlap, but nothing is skipped either: five quick clicks are five calls, each waiting for the one before. `"latest"` and `"drop"` decide which of those calls are worth making; `"queue"` adds nothing for Server Actions.

- The optimistic update is shown at once; only the server call waits for its turn.
- A Server Action cannot be stopped once it was sent, so no mode aborts a call in flight.
- A skipped run ends as `cancelled` with a `MutationSkippedError` (`reason` is `"busy"` or `"superseded"`), and its optimistic update is rolled back. `isMutationSkippedError(result.error)` tells it apart from a cancellation by the user.
- Cancelling a run whose action was already called aborts the `signal` the action got (`context.signal`). An action that stops on it, such as a `fetch` with that signal, ends the run as `cancelled` and rolls back its update. A Server Action cannot be stopped once sent: the run waits for its answer and ends with it, so a change the server made stays on screen.
- Runs are scheduled per flow across all components, and runs with different keys never wait for each other.
- `defineMutation(...).client(action, { concurrency })` takes the same option.
- `useFlowForm` submissions of one form are already queued by React's `useActionState`; `concurrency` coordinates runs across forms and components.
- `useMutationState(flow, { events, key })` shows the runs of one key anywhere in the tree, e.g. "Saving…" next to the todo being toggled.

## Why Optimistic Updates Feel Fast

The UI does not wait for the server response before showing the change.

The sequence looks like this:

1. the user triggers the mutation
2. the flow immediately applies an optimistic patch
3. the resource store changes
4. `useResource(...)` observes the new state
5. React re-renders immediately
6. the server response arrives later

```mermaid
flowchart TD
    A["User intent"] --> B["run(input)"]
    B --> C["Optimistic patch applied"]
    C --> D["Resource store updated"]
    D --> E["React re-render"]
    E --> F["User sees pending item immediately"]
    B --> G["Server action in flight"]
    G --> H{"Server result"}
    H -->|"success"| I["Reconcile optimistic item"]
    H -->|"error"| J["Rollback optimistic item"]
```

## Where Consistency And Invalidation Fit

After a successful mutation, an optimistic UI update alone is not enough. You also need to keep server cache and future reads in sync.

That is why Mutaflow models these separately:

- `invalidate`
- `consistency`

`consistency` defines the read-your-own-writes strategy.

Examples:

- `immediate`
- `staleWhileRevalidate`
- `manual`

```mermaid
flowchart LR
    SUCCESS["Mutation success"] --> CONS["Consistency preset"]
    SUCCESS --> INV["Invalidations"]

    CONS --> STRAT1["immediate"]
    CONS --> STRAT2["staleWhileRevalidate"]
    CONS --> STRAT3["manual"]

    INV --> TAGS["tag invalidation"]
    INV --> PATHS["path invalidation"]
```

## What This Looks Like In Next.js

Cache invalidation must run on the server, but the client flow also needs to know what was invalidated for its events, devtools and tests. A **flow contract** lets you declare it once:

1. `defineFlowContract(...)` lives in a shared module without `"use client"` or `"use server"`.
2. The server action is wrapped with `withFlowContract(contract, action, bindings)` from `mutaflow/next/server`. After the action succeeds, the contract is applied through Next cache APIs.
3. The client flow spreads the same contract into `createFlow({ ...contract })`, so its events report exactly what the server applied.

Both sides resolve the contract with the same function (`resolveFlowContract`), so the tag and path lists cannot drift apart. Without a contract, the client-side `invalidate` and `consistency` are metadata only: they describe the mutation but do not touch the Next cache.

```mermaid
sequenceDiagram
    participant UI as "Client UI"
    participant F as "Mutaflow Flow"
    participant SA as "Server Action (withFlowContract)"
    participant NC as "Next cache"

    UI->>F: run(input)
    F->>SA: call action(input)
    SA->>SA: write data
    SA->>NC: contract → updateTag / revalidateTag / revalidatePath
    SA-->>F: return result
    F->>F: same contract → invalidations in events
    F-->>UI: reconcile and finish
```

```ts
// lib/todo-contract.ts (shared, no directive)
export const createTodoContract = defineFlowContract<CreateTodoInput, Todo>({
  consistency: ({ result }) =>
    consistency.immediate({
      tags: [tags.todos.list(), tags.todos.byId(result.id)],
    }),
});

// app/actions.ts
"use server";
export const createTodoAction = withFlowContract(
  createTodoContract,
  async (input: CreateTodoInput) => insertTodo(input.title),
  { revalidateTag, updateTag, revalidatePath },
);

// lib/flows.ts
"use client";
export const createTodoFlow = createFlow({
  action: createServerActionAdapter(createTodoAction),
  ...createTodoContract,
});
```

When something else builds the server action, such as next-safe-action, apply the contract inside it with `applyFlowContract(contract, input, result, bindings)` after the mutation succeeded. `withFlowContract` calls the same function.

## Where Devtools And Testkit Get Their Data

They are not bolted onto the flow as separate systems. They observe the same event stream and resource state that the flow already produces during execution.

```mermaid
flowchart LR
    FLOW["Flow runtime"] --> EVENTS["Event store"]
    FLOW --> STORE["Resource store"]

    EVENTS --> DEVTOOLS["@mutaflow/devtools"]
    EVENTS --> TESTKIT["@mutaflow/testkit"]
    STORE --> TESTKIT
```

## The Most Useful Mental Model

The cleanest way to think about Mutaflow is:

- the server action changes the data
- the flow defines mutation behavior
- the store drives optimistic UI
- the event store provides observability
- `next/server` helpers connect the mutation to the Next.js cache lifecycle

That is why Mutaflow feels less like a small action helper and more like a mutation orchestration layer.
