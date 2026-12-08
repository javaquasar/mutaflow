# mutaflow

[![CI](https://github.com/javaquasar/mutaflow/actions/workflows/ci.yml/badge.svg)](https://github.com/javaquasar/mutaflow/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

Mutation orchestration for Next.js Server Actions.

Mutaflow helps with the layer after an action already exists:
- optimistic UI
- rollback and reconcile
- invalidation and consistency
- mutation lifecycle hooks and middleware
- Next cache integration

## Install

```bash
npm install mutaflow
```

## Quick Start

Declare the cache effects of a mutation once, in a module shared by the server and the client:

```ts
// lib/post-contract.ts (no "use client" / "use server")
import { defineFlowContract } from "mutaflow";
import { consistency, tags, paths } from "mutaflow/next";

export const createPostContract = defineFlowContract<CreatePostInput, Post>({
  consistency: ({ result }) =>
    consistency.immediate({
      tags: [tags.posts.list(), tags.posts.byId(result.id)],
      paths: [paths.posts(result.id)],
    }),
});
```

The server action applies the contract after it succeeds. `updateTag` exists from Next.js 16 and gives `consistency.immediate` read-your-own-writes; on Next.js 15, leave it out and tags are expired with `revalidateTag`:

```ts
// app/actions.ts
"use server";
import { revalidatePath, revalidateTag, updateTag } from "next/cache";
import { withFlowContract } from "mutaflow/next/server";

export const createPost = withFlowContract(
  createPostContract,
  async (input: CreatePostInput) => db.posts.insert(input),
  { revalidateTag, updateTag, revalidatePath },
);
```

The client flow uses the same contract, so its events and devtools report exactly what the server invalidated:

```ts
// lib/flows.ts
"use client";
import { createFlow, optimistic } from "mutaflow";
import { createServerActionAdapter } from "mutaflow/next";

export const createPostFlow = createFlow({
  action: createServerActionAdapter(createPost),
  ...createPostContract,
  optimistic: optimistic.insert({
    target: "posts:list",
    item: (input) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
  }),
});
```

Render it with `useOptimisticFlow`. The optimistic item is layered on top of the data from your Server Component and replaced by the real post when the revalidated data arrives; there is no client store to hydrate:

```tsx
"use client";
import { useOptimisticFlow } from "mutaflow/react";

export function Posts({ posts }: { posts: Post[] }) {
  const createPost = useOptimisticFlow(createPostFlow, posts);

  return (
    <>
      <button disabled={createPost.pending} onClick={() => createPost.run({ title: "Hello" })}>
        New post
      </button>
      {createPost.state.map((post) => <PostRow key={post.id} post={post} />)}
    </>
  );
}
```

## One Definition per Mutation (experimental)

`defineMutation` declares what the server action and the client flow share: the name, the input schema (any Standard Schema: zod, valibot, arktype) and the cache contract. Each side builds its part from it, so the two cannot drift apart.

```ts
// lib/todos.mutation.ts: shared, no "use client" / "use server"
import { z } from "zod";
import { consistency, defineMutation, tags } from "mutaflow/next";

export const createTodo = defineMutation<{ title: string }, Todo>({
  name: "createTodo",
  input: z.object({ title: z.string().trim().min(1, "Title is required") }),
  consistency: ({ result }) =>
    consistency.immediate({ tags: [tags.todos.list(), tags.todos.byId(result.id)] }),
});
```

```ts
// app/actions.ts
"use server";
import { revalidatePath, revalidateTag, updateTag } from "next/cache";
import { createMutationAction } from "mutaflow/next/server";

export const createTodoAction = createMutationAction(
  createTodo,
  async (input) => db.todos.insert(input),
  { revalidateTag, updateTag, revalidatePath },
);
```

```tsx
// lib/flows.ts ("use client") and the form
export const createTodoFlow = createTodo.client(createTodoAction, {
  optimistic: optimistic.insert<{ title: string }, Todo>({ item: (input) => ({ id: "temp", ...input }) }),
});

const form = useFlowForm(createTodoFlow, { state: todos });
```

- The form is validated with the schema before the flow runs. The server action validates the input again, because it is a public endpoint: issues come back as field errors and the handler does not run.
- The contract is applied on the server after the handler succeeds, and the flow reports the same invalidations in its events and devtools.
- The flow brings the schema's `parse`, so `useFlowForm` needs only the server data.
- The server validates the parsed value, so schema transforms must give the same result twice (`trim()` does).

## Concurrent Runs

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

**With Server Actions.** Next.js already sends the Server Actions of a page one at a time, in order. So they never overlap, but nothing is skipped either: five quick clicks are five calls, each waiting for the one before. `"latest"` and `"drop"` decide which of those calls are worth making. `"queue"` adds nothing for Server Actions; it is for other actions.

- The optimistic update is shown at once; only the server call waits for its turn.
- A Server Action cannot be stopped once it was sent, so no mode aborts a call in flight.
- A skipped run ends as `cancelled` with a `MutationSkippedError` (`reason` is `"busy"` or `"superseded"`), and its optimistic update is rolled back. `isMutationSkippedError(result.error)` tells it apart from a cancellation by the user.
- Runs are scheduled per flow across all components, and runs with different keys never wait for each other.
- `defineMutation(...).client(action, { concurrency })` takes the same option.
- `useFlowForm` submissions of one form are already queued by React's `useActionState`; `concurrency` coordinates runs across forms and components.

### Recipe: a checkbox clicked quickly (`latest`)

Four quick clicks on a checkbox: Next.js would send four calls, one after another. With `latest` per todo, only the call in flight and the newest click reach the server, and the end state is the last click. Other todos do not wait. This is the toggle in [`examples/next-app`](https://github.com/javaquasar/mutaflow/tree/main/examples/next-app); its end-to-end test clicks four times and counts two calls:

```ts
// lib/flows.ts
export const toggleTodoFlow = toggleTodo.client(toggleTodoAction, {
  concurrency: { mode: "latest", key: (input) => input.id },
  optimistic: {
    apply: (todos: Todo[], input: ToggleTodoInput) =>
      todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)),
  },
});

// component: the checkbox reads the optimistic state, so every click flips the latest value
const toggle = useOptimisticFlow(toggleTodoFlow, todos);
<input type="checkbox" checked={todo.done} onChange={() => toggle.run({ id: todo.id, done: !todo.done })} />
```

### Recipe: a payment button (`drop`)

A second click while the first payment is in flight is skipped before anything is shown, and the server is called once:

```tsx
const payFlow = createFlow({
  name: "payOrder",
  action: createServerActionAdapter(payOrderAction),
  concurrency: { mode: "drop", key: (input) => input.orderId },
});

function PayButton({ orderId }: { orderId: string }) {
  const pay = useFlow(payFlow);

  async function onClick() {
    const result = await pay.run({ orderId });

    if (result.status === "cancelled" && isMutationSkippedError(result.error)) {
      return; // a payment for this order is already on its way
    }
    // handle success or failure as usual
  }

  return <button onClick={onClick} disabled={pay.pending}>{pay.pending ? "Paying..." : "Pay"}</button>;
}
```

`disabled={pay.pending}` covers clicks in this component; `drop` also covers a second button for the same order elsewhere on the page, and clicks that land before React re-renders.

`drop` stops double clicks. A retry after a lost response and a second tab need the server: see [Idempotent Retries](#idempotent-retries). The payment page in [`examples/next-app`](https://github.com/javaquasar/mutaflow/tree/main/examples/next-app) (`/pay/[orderId]`) puts the three together, with end-to-end tests for each case.

### Recipe: autosave (`latest`)

Every keystroke starts a run, but the server sees at most one call in flight and one waiting, always with the newest text:

```tsx
const saveNoteFlow = createFlow({
  name: "saveNote",
  action: createServerActionAdapter(saveNoteAction),
  concurrency: { mode: "latest", key: (input) => input.noteId },
});

function NoteEditor({ note }: { note: Note }) {
  const save = useFlow(saveNoteFlow);

  return (
    <>
      <textarea defaultValue={note.text} onChange={(event) => save.run({ noteId: note.id, text: event.target.value })} />
      <span>{save.pending ? "Saving..." : "Saved"}</span>
    </>
  );
}
```

Typing "hello" while the first save is in flight sends "h", then "hello": the runs for "he", "hel" and "hell" end as `cancelled` with `reason: "superseded"` and never reach the server.

## Idempotent Retries

`retries` repeats a call that failed on the way back, for example after a network timeout. The server may already have done the mutation: without protection, the retry creates a second order or charges twice. Mutaflow gives every run a random `mutationId`, sends the same id with each attempt, and `idempotency` on the server runs the handler at most once per id:

```ts
// lib/idempotency.ts (server)
import { createMemoryIdempotencyStore } from "mutaflow/next/server";
export const idempotencyStore = createMemoryIdempotencyStore();

// app/actions.ts
"use server";
export const createOrderAction = createMutationAction(createOrder, insertOrder, { revalidateTag, updateTag, revalidatePath }, {
  idempotency: {
    store: idempotencyStore,
    scope: async () => (await auth()).userId, // ids of one user never answer another
  },
});

// lib/flows.ts ("use client"): `.client` forwards the mutation id
export const createOrderFlow = createOrder.client(createOrderAction);
// component
const order = useFlow(createOrderFlow, { retries: 2 });
```

What the server does with a call that has a mutation id:

| The id is | Result |
|---|---|
| new | the handler runs; a success is stored for `ttlMs` (24 hours), a failure or thrown error frees the id so a retry runs again |
| stored with the same input | the stored result is returned without running the handler; the contract is applied again, so this response has the fresh data |
| still running (a retry arrived first) | waits up to `waitMs` (10 s) for the result, then returns `actionFailure` with code `"mutation_in_progress"` |
| stored with another input | `actionFailure` with code `"idempotency_key_reused"` |

- A new run (a new click or submit) has a new id; only the attempts of one run share it. Pass `mutationId` to `runFlow` to choose it.
- Calls without an id (a plain `action(input)`) run as before.
- `createMemoryIdempotencyStore()` is for development, tests and a single server. With several instances, use the Redis store below, or implement `IdempotencyStore` (`claim`, `get`, `complete`, `release`) over a table; `claim` must be atomic. Check your own store with `idempotencyStoreConformance` from `@mutaflow/testkit`.
- `withFlowContract` takes the same option. With `createServerActionAdapter`, pass `forwardContext: true` to send the id.
- The result is stored as returned by the handler, so a store that serializes it must keep it the same as the Server Action response would (JSON-like data).

### Redis

`mutaflow/redis` keeps the ids in Redis, shared by every server instance. Pass the client your app already uses; mutaflow does not depend on one:

```ts
// lib/idempotency.ts (server)
import { Redis } from "ioredis"; // or: import { createClient } from "redis"
import { createRedisIdempotencyStore } from "mutaflow/redis";

export const idempotencyStore = createRedisIdempotencyStore(new Redis(process.env.REDIS_URL!), {
  prefix: "myapp:", // optional
});
```

- Works with ioredis (`Redis`, `Cluster`) and node-redis (`createClient()`, v4 or later). For any other client, pass a function that sends a raw command: `createRedisIdempotencyStore((args) => client.sendCommand(args))`; for a node-redis cluster, `(args) => cluster.sendCommand(args[1], false, args)`.
- `claim` is `SET key value NX PX ttl`: of two calls with the same id, on any instances, one runs the handler. `complete` is `SET ... PX ttl`, `release` is `DEL`.
- Results are stored as JSON, which turns a `Date` into a string. Return JSON-like data from mutations, or pass `serializer: { stringify: superjson.stringify, parse: superjson.parse }`.
- Checked in CI against Redis 6.2 and 8 and Valkey 8, with ioredis and node-redis.

## Undo Window

"Deleted. Undo" needs the change on screen at once while the server call waits. `undo: { delayMs }` holds the action after the optimistic update; cancelling the run within the window rolls it back, and the action is never called:

```tsx
export const deleteTodoFlow = deleteTodo.client(deleteTodoAction, {
  undo: { delayMs: 3_000 },
  optimistic: { apply: (todos: Todo[], input: { id: string }) => todos.filter((todo) => todo.id !== input.id) },
});

function Todos({ todos }: { todos: Todo[] }) {
  const remove = useOptimisticFlow(deleteTodoFlow, todos, { events });
  // Runs in their window; useMutationState re-renders when a window ends.
  const undoable = useMutationState(deleteTodoFlow, { events }).pendingRuns.filter((run) => run.undoable);

  return (
    <>
      {remove.state.map((todo) => (
        <button key={todo.id} onClick={() => remove.run({ id: todo.id })}>Delete {todo.title}</button>
      ))}
      {undoable.map((run) => (
        <button key={run.flowId} onClick={() => remove.cancel(run.flowId)}>Undo</button>
      ))}
    </>
  );
}
```

- The run emits `flow:undo-window` with `undoUntil`. `useMutationState` reports it per run as `undoUntil` and `undoable`.
- Cancel with `cancel(flowId)` from `useFlow`, `useOptimisticFlow` or `useFlowForm`, or with the run's `signal`. An undone run ends as `cancelled` with `attempts: 0`.
- After the window the run goes on as usual: `concurrency`, `retries` and the contract apply.
- The held change lives in the page. If the page is closed within the window, the action is not called.

## Mutation State Anywhere

A "Saving…" badge in the header or a spinner on a list row often lives far from the component that started the mutation. `useMutationState` reads the runs of a flow from the event store, in any component:

```tsx
import { useMutationState } from "mutaflow/react";

function TodoSaveStatus({ id }: { id: string }) {
  // `key` uses the flow's concurrency key: only the runs for this todo.
  const { pending, latest } = useMutationState(toggleTodoFlow, { events, key: id });

  if (pending) return <span>Saving…</span>;
  if (latest?.status === "error") return <span>Not saved</span>;
  return null;
}

function SavingSummary() {
  const { pendingRuns } = useMutationState(toggleTodoFlow, { events });
  return <span>{pendingRuns.length > 0 ? "Saving…" : "All changes saved"}</span>;
}
```

It returns:

- `pending`: whether a run is in flight, including runs waiting for their turn under `concurrency`;
- `pendingRuns`: those runs, oldest first, each with its `flowId`, `input` and `startedAt`, and for a flow with `undo`, `undoUntil` and `undoable`;
- `latest`: the run that ended last, with its `status` (`"success"`, `"error"` or `"cancelled"`), `result` or `error`, and `settledAt`. Runs skipped by `concurrency` are left out: they never reached the server.

Filter with `key` (needs `concurrency: { mode, key }` on the flow) or with `match: (input) => boolean`. Pass the same `events` store the flow runs with (`useFlow`, `useOptimisticFlow` and `useFlowForm` take it as `events`). Runs are told apart by the flow name, so give flows that share a store distinct names. Outside React, `getMutationState(events.getEvents(), flow, { key })` computes the same summary.

## Why Mutaflow

Mutaflow is aimed at teams that like Server Actions but do not want mutation logic to dissolve into ad hoc glue code.

It gives one place to describe:
- optimistic apply
- rollback
- reconcile
- invalidation
- consistency policy
- retries and cancellation
- lifecycle hooks

## Visuals

### Devtools Overview

![Mutaflow Devtools Overview](https://raw.githubusercontent.com/javaquasar/mutaflow/main/docs/assets/devtools-overview.svg)

### Devtools Inspector

![Mutaflow Devtools Inspector](https://raw.githubusercontent.com/javaquasar/mutaflow/main/docs/assets/devtools-inspector.svg)

## Comparison

### Mutaflow vs `next-safe-action`

The two libraries solve different halves of a mutation, and they work together.

- **`next-safe-action`** builds the server action: input validation, middleware with typed context (auth, rate limits), server error handling, and hooks to call the action from the client.
- **Mutaflow** organizes what happens around the call: the optimistic update, retries and cancellation, which cache tags and paths the mutation invalidates, field errors in forms, and an event log you can inspect in devtools and assert on in tests.

| | `next-safe-action` | Mutaflow |
|---|---|---|
| Input validation on the server | yes, any Standard Schema (`inputSchema`) | yes, with `createMutationAction` (experimental) or by hand |
| Server middleware and typed context (auth, metadata) | yes (`use`, `metadata`) | no: check auth in the action |
| Output validation, bind args | yes | no |
| Error handling | `serverError`, `validationErrors`, `returnValidationErrors`, `handleServerError` | `actionFailure` / `FlowActionError`: field errors and messages survive production builds |
| Client hooks | `useAction`, `useOptimisticAction` | `useFlow`, `useOptimisticFlow`, `useFlowForm` |
| Optimistic updates | `useOptimisticAction` with an `updateFn` | `useOptimisticFlow` on server data, or a resource store with rollback and reconcile |
| Forms | through its react-hook-form adapter | `useFlowForm` on `useActionState`: schema parsing in the form, field errors from the client and the server |
| Retries and cancellation | no | yes, per flow |
| Undo window ("Deleted. Undo") before the call is sent | no | `undo: { delayMs }` |
| A retry does not repeat a mutation that already happened | no | `idempotency` on the server action, per mutation id |
| Concurrent runs of one mutation | no | `concurrency`: queue, drop or keep the latest run, per key |
| Mutation state outside the component that started it | no | `useMutationState(flow, { key })` |
| Cache invalidation | you call `revalidateTag` / `revalidatePath` in the action | declared once in a contract and applied by the server action; the client flow reports what was invalidated |
| One definition for server and client | no | `defineMutation` (experimental): name, schema and contract shared by both sides |
| Lifecycle hooks | `onExecute`, `onSuccess`, `onError`, `onSettled` | `beforeRun`, `onSuccess`, `afterSuccess`, `onError`, `onSettled`, plus client middleware and an event log |
| Devtools, OpenTelemetry, Sentry | no | `@mutaflow/devtools`, `mutaflow/otel`, `mutaflow/sentry` |
| One trace from the click to the server handler | no | the flow sends `traceparent`; `continueTrace` on the server action |
| Test helpers | no | `@mutaflow/testkit` |
| Maturity | v8, widely used | v0.x, the API may still change |

**Choose `next-safe-action` alone** when you mainly need safe, validated actions with auth middleware, and the client only calls them and shows the result.

**Choose Mutaflow** when the client side of a mutation gets complex: optimistic UI, retries, several caches to keep fresh, forms with server field errors, or when you want to see and test what each mutation did.

**Use both** to keep `next-safe-action` for the action and its middleware, and let Mutaflow run the flow around it. The contract is shared as usual, and the action applies it with `applyFlowContract` after the work is done:

```ts
// lib/todos.contract.ts (shared)
export const createTodoContract = defineFlowContract<CreateTodoInput, Todo>({
  consistency: ({ result }) => consistency.immediate({ tags: [tags.todos.byId(result.id)] }),
});
```

```ts
// app/actions.ts
"use server";
import { createSafeActionClient } from "next-safe-action";
import { applyFlowContract } from "mutaflow/next/server";
import { revalidatePath, revalidateTag, updateTag } from "next/cache";

const actionClient = createSafeActionClient();

export const createTodoAction = actionClient
  .inputSchema(createTodoInput)
  .action(async ({ parsedInput }) => {
    const todo = await db.todos.insert(parsedInput);

    await applyFlowContract(createTodoContract, parsedInput, todo, { revalidateTag, updateTag, revalidatePath });

    return todo;
  });
```

```ts
// lib/flows.ts
"use client";
import { createNextSafeActionFlow } from "mutaflow/next-safe-action";

export const createTodoFlow = createNextSafeActionFlow({
  name: "createTodo",
  action: createTodoAction,
  ...createTodoContract,
  optimistic: optimistic.insert({
    position: "start",
    item: (input: CreateTodoInput) => ({ ...input, id: "temp", pending: true }),
  }),
});
```

`createNextSafeActionFlow` turns `serverError` and `validationErrors` into a typed `NextSafeActionError`, and `useFlowForm` maps `validationErrors` (flattened or formatted) to form fields. In this setup, report expected errors the `next-safe-action` way (`returnValidationErrors`), not with `actionFailure`: `next-safe-action` would return an `actionFailure` as successful `data`.

### Mutaflow vs Handwritten Server Action Glue

Handwritten glue gives total freedom, but usually spreads mutation behavior across multiple places.

Mutaflow centralizes that behavior in flow definitions and gives you a more inspectable system.

## Key Surfaces

- `mutaflow`
- `mutaflow/react`
- `mutaflow/next`
- `mutaflow/next/server`
- `mutaflow/next-safe-action`
- `mutaflow/otel`: OpenTelemetry sink for the mutation event log
- `mutaflow/sentry`: Sentry sink for the mutation event log
- `mutaflow/redis`: idempotency store in Redis, for ioredis and node-redis

## Ecosystem

- `@mutaflow/devtools`
- `@mutaflow/testkit`

## Examples

- consumer demo: [examples/published-next-app/README.md](https://github.com/javaquasar/mutaflow/blob/main/examples/published-next-app/README.md)
- concepts guide: [docs/CONCEPTS.md](https://github.com/javaquasar/mutaflow/blob/main/docs/CONCEPTS.md)

## Status

`v0.5` is the early-adopter release line. `defineMutation` is experimental: its API may still change in a minor release. See the [changelog](https://github.com/javaquasar/mutaflow/blob/main/CHANGELOG.md) for what changed in each release.
