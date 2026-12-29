# Mutaflow Features

Every feature of `mutaflow`, with its options and examples. The [documentation site](https://javaquasar.github.io/mutaflow/) shows each section as a page of its own, with search. For a short overview, see the [package README](../packages/mutaflow/README.md).

## Install

```bash
npm install mutaflow
```

Or start from a working Next.js app, a todo list with an optimistic form, rollback and the devtools panel:

```bash
npx create-next-app@latest my-app -e https://github.com/javaquasar/mutaflow/tree/main/examples/published-next-app
```

On the server it needs Node.js 22.12 or later (Node 22 is supported until its end of life in April 2027), or an edge runtime: the server entry points (`mutaflow/next/server`, `http`, `realtime`, `redis`, `saga`) use only web APIs, and CI runs them in Cloudflare's workerd and Vercel's Edge Runtime. In the browser and in React Native it needs nothing beyond what React 19 needs.

## Quick Start

New here? [The tutorial](https://javaquasar.github.io/mutaflow/guide/tutorial) builds a smaller app one step at a time, with no database.

A Next.js page that creates posts. `Post` and `CreatePostInput` are your types, and `db` is your data layer:

```ts
// lib/posts.ts
export type Post = { id: string; title: string; pending?: boolean };
export type CreatePostInput = { title: string };
```

Declare the cache effects of a mutation once, in a module shared by the server and the client:

```ts
// lib/post-contract.ts (no "use client" / "use server")
import { defineFlowContract } from "mutaflow";
import { consistency, tags, paths } from "mutaflow/next";
import type { CreatePostInput, Post } from "./posts";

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
import { db } from "@/lib/db";
import { createPostContract } from "@/lib/post-contract";
import type { CreatePostInput } from "@/lib/posts";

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
import { createPost } from "@/app/actions";
import { createPostContract } from "./post-contract";
import type { CreatePostInput, Post } from "./posts";

export const createPostFlow = createFlow({
  name: "createPost",
  action: createServerActionAdapter(createPost),
  ...createPostContract,
  optimistic: optimistic.insert<CreatePostInput, Post>({
    target: "posts:list",
    item: (input) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
  }),
});
```

The page caches the posts under the tag the contract invalidates, so after the action it reads them again, with the new post. This is `cacheComponents`, on in new Next.js 16 apps; without it, `unstable_cache(() => db.posts.list(), ["posts"], { tags: cacheTags(tags.posts.list()) })` does the same:

```tsx
// app/posts/page.tsx
import { cacheTag } from "next/cache";
import { cacheTags, tags } from "mutaflow/next";
import { db } from "@/lib/db";
import { Posts } from "./posts-list";

async function listPosts() {
  "use cache";
  cacheTag(...cacheTags(tags.posts.list()));
  return db.posts.list();
}

export default async function PostsPage() {
  return <Posts posts={await listPosts()} />;
}
```

Render them with `useOptimisticFlow`. The optimistic item is layered on top of the data from the page and replaced by the real post when the revalidated data arrives; there is no client store to hydrate:

```tsx
// app/posts/posts-list.tsx
"use client";
import { useOptimisticFlow } from "mutaflow/react";
import { createPostFlow } from "@/lib/flows";
import type { Post } from "@/lib/posts";

export function Posts({ posts }: { posts: Post[] }) {
  const createPost = useOptimisticFlow(createPostFlow, posts);

  return (
    <>
      <button disabled={createPost.pending} onClick={() => createPost.run({ title: "Hello" })}>
        New post
      </button>
      <ul>
        {createPost.state.map((post) => (
          <li key={post.id} style={{ opacity: post.pending ? 0.5 : 1 }}>
            {post.title}
          </li>
        ))}
      </ul>
    </>
  );
}
```

### When a run ends

Pass `onSuccess`, `onError` and `onSettled` to the hook for every run, or to `run` for one run, e.g. to show a toast or navigate:

```tsx
const createPost = useOptimisticFlow(createPostFlow, posts, {
  onError: (error, input, result) => toast(result.queued ? "Saved offline, will retry" : "Could not save"),
});

createPost.run({ title: "Hello" }, { onSuccess: (post) => router.push(`/posts/${post.id}`) });
```

- `useFlow`, `useOptimisticFlow` and `useFlowForm` take them. The hook's are called first, then the run's, and each is awaited before `run` resolves.
- `onSuccess(data, input, result)` after a success; `onError(error, input, result)` after a failure, also when an outbox queued the run (`result.queued`); `onSettled(result, input)` after either, and after a cancelled run.
- They are called after the optimistic update is gone. To load new data under it, use [`refresh`](#other-frameworks-http).
- A run that ends after a re-render calls the callbacks of the latest render. None is called after the component unmounted or `reset()`.
- The run itself goes on after the component unmounted: see [below](#when-the-user-leaves-the-page).
- A callback that throws is logged and does not change the result.
- `result.mutationId` is the id the server action got as `context.mutationId`, the same for every retry: use it to ask the server about this run, e.g. the steps of a saga.
- These are for the UI. The `onSuccess` / `onError` / `onSettled` of `createFlow` are part of the run: they run outside React too, and an error thrown in its `onSuccess` fails the run.

### When the user leaves the page

A user who clicks "Save" and goes to the next page expects the change to be saved. So a run does not end with the component that started it: it is sent, retried and refreshes the caches as if the component were still there. That includes a change that was still waiting, in an undo window or for typing to pause (`coalesce`).

- The callbacks of the hook and of `run` are not called any more: there is nothing left to show them. For a failure the user should hear about anyway, use the `onError` of `createFlow`, or watch `events` in the layout of the app (`useMutationState`, `useMutationEvents`).
- An undo window goes on without its button, if the button was in that component. To let users undo from the next page, call the hook in the layout, and show the button there.
- `useFlow(flow, { cancelOnUnmount: true })` cancels the runs instead when the component unmounts, or when React's `<Activity>` hides it. Use it for work that is of no use without the component, such as a preview or a search. All three hooks take it. Before 1.7 this was the default.
- React holds back a navigation while a form or `useOptimistic` waits for the server, so with `useOptimisticFlow` and `useFlowForm` the next page can wait for the answer. It does not wait for an undo window of `useOptimisticFlow`. `useFlow` never holds a navigation back.
- This is about moving within the app. A closed tab or a reload ends everything on the page: the [offline outbox](#offline-outbox) keeps changes through that.

### Settings for the whole app

`store`, `events`, `outbox` and the rest are usually the same everywhere. `<MutaflowProvider>` gives them to every hook below it. The store and the outbox cannot be passed from a Server Component, so in Next.js the provider goes in a client component of its own:

```tsx
// app/providers.tsx
"use client";
import { MutaflowProvider } from "mutaflow/react";
import { events, outbox, store } from "@/lib/client";

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <MutaflowProvider store={store} events={events} outbox={outbox} retries={1}>
      {children}
    </MutaflowProvider>
  );
}
```

Render it in the layout, and the hooks need only what is their own:

```tsx
const toggle = useFlow(toggleTodoFlow);
const todos = useResource(todosKey);
const { pending } = useMutationState(toggleTodoFlow);
const stage = useFlowState("toggleTodo");
const waiting = useOutbox();
```

- An option passed to a hook wins, `retries: 0` included; `undefined` means the provider's. A provider inside another one changes only the settings it names, for a part of the app with its own events, say.
- **`outbox`** is used by the flows in its `flows`. The others run without it, because it could not send them again: a failure without a connection ends their run, and the update is taken back. An outbox passed to a hook directly is used as it is.
- **`retries`** is for all flows, those that insert or pay too. Make a repeated call safe with [`idempotency`](#idempotent-retries), or set `retries` only where it is.
- **`refresh`** is for `useOptimisticFlow` and `useFlowForm` when the data comes from the loaders of a router ([more](#other-frameworks-http)). In a Next.js app with Server Actions, leave it out.
- `faults` and `cancelOnUnmount` can be set there too. `runFlow` outside React, `subscribeToInvalidations` and the devtools still take theirs directly.

## One Definition per Mutation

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
- The contract is applied on the server after the handler succeeds, and the flow reports the same invalidations in its events and devtools. If applying it fails (the cache is down, or `consistency` throws), the error is logged and the caller gets the handler's result: the change was made, and an error would make the client roll it back and retry.
- For a mutation whose failure changes data too, such as a saga that undid its steps, add `invalidateOnFailure` (a list, or a function of `{ input, failure }`). It is applied on the server when the handler returns a failure or throws a `FlowActionError`, with `updateTag` when it is bound, so the user sees the data as the failure left it. A call refused before the handler ran (`ctx`, `authorize`, `rateLimit`, `precondition`, input validation) changed nothing and invalidates nothing. The client flow does not report these invalidations.
- The flow brings the schema's `parse`, so `useFlowForm` needs only the server data.
- A form with its own library reads a failed run with `getFormErrors(result.error, createTodo)`: `{ fieldErrors, formErrors }`, the same mapping `useFlowForm` uses. See the [form library recipes](https://github.com/javaquasar/mutaflow/blob/main/docs/recipes/form-libraries.md).
- The server validates the parsed value, so schema transforms must give the same result twice (`trim()` does).

### Before JavaScript has loaded

`useFlowForm` runs the flow on the client, so a form submitted before the page is hydrated (a slow network, a failed script) would do nothing. `createFormAction` makes the server action of the form, and with it the form works without JavaScript:

```ts
// app/actions.ts
"use server";
import { createFormAction, createMutationAction } from "mutaflow/next/server";

export const createTodoAction = createMutationAction(createTodo, insertTodo, { revalidateTag, updateTag, revalidatePath });
export const createTodoFormAction = createFormAction(createTodo, createTodoAction);
```

```tsx
const form = useFlowForm(createTodoFlow, { state: todos, formAction: createTodoFormAction });
```

- Until the page is hydrated, `form.action` posts the form to `createTodoFormAction`, and the page comes back with the result in `formState`: field errors with the text the user typed, or a success, with the server data revalidated. The page needs nothing else: it is React's `useActionState` with a Server Action.
- After hydration, submissions run the flow as before: optimistic update, retries, events.
- `createFormAction` reads the form with the mutation's schema and calls the action you give it, so the server validation, `ctx`, guards and invalidations are those of `createMutationAction`. Failures come back as field and form errors; a thrown error is rethrown, so `redirect()` and `notFound()` work.
- A submission without JavaScript has no mutation id, so `idempotency` does not apply to it, and there is no optimistic update.
- For a form that can land on another page before hydration, pass that page's URL as `permalink`.

### What the server sends back

Whatever the handler returns goes to the browser, extra fields included: TypeScript lets a database row with a `passwordHash` pass as a `User`. Give the mutation an `output` schema, and the client gets the schema's value instead:

```ts
// lib/users.mutation.ts
const User = z.object({ id: z.string(), name: z.string() });

export const renameUser = defineMutation<RenameUserInput, z.infer<typeof User>>({
  name: "renameUser",
  input: renameUserInput,
  output: User,
  consistency: ({ result }) => consistency.immediate({ tags: [tags.users.byId(result.id)] }),
});
```

```ts
// app/actions.ts: the row has more columns than the client should see
export const renameUserAction = createMutationAction(renameUser, (input) => db.users.rename(input), cache);
```

- Any Standard Schema. A zod object drops the fields it does not name; `z.looseObject` keeps them. A transform applies, and the contract gets the schema's value as `result`.
- `idempotency` stores what was sent, so the extra fields do not reach Redis or Postgres either.
- **A result that does not match is not sent.** The change was made by then, so the call does not count as failed: its caches are refreshed, the mutation id is kept so a retry does not run the handler again, and the audit entry is a `success` with the code `invalid_output`. The client gets a failure with the code `"invalid_output"` and a message that the change was saved; it does not retry or queue it, and `refresh` runs. The server log says which fields did not match, without the result.
- Failures of the handler are not checked. `withFlowContract` has no `output`; `createMutationHandler` (`mutaflow/http`) and `createActionClient` apply it.

### Failure codes

A failure's `code` is a `string` by default. Declare the codes a mutation can fail with as the third type argument, and both sides are checked:

```ts
// lib/todos.mutation.ts
export const createTodo = defineMutation<CreateTodoInput, Todo, "title_taken" | "too_many_todos">({ name: "createTodo", input });
```

```ts
// app/actions.ts: the handler may return only these codes and mutaflow's own
export const createTodoAction = createMutationAction(
  createTodo,
  async (input) => {
    if (await titleExists(input.title)) return actionFailure({ code: "title_taken", fieldErrors: { title: ["Already exists"] } });
    return insertTodo(input.title);
  },
  cache,
);
```

```ts
// the client: the mutation types error.code
if (isFlowActionError(error, createTodo)) {
  switch (error.code) {
    case "title_taken": // declared
    case "too_many_todos":
    case "rate_limited": // mutaflow's own: MutaflowFailureCode
  }
}
```

- The codes are types only: nothing changes at runtime, and without the third type argument any code goes, as before.
- Mutaflow's own codes (`MutaflowFailureCode`) are always allowed: `invalid_input`, `unauthorized`, `forbidden`, `rate_limited`, `conflict`, `precondition_required`, `idempotency_key_reused`, `mutation_in_progress`, `invalid_output`, `invalid_request`, `method_not_allowed`, `unknown_action` and `saga_failed`.
- Give `actionFailure` no type argument, or both (`actionFailure<CreateTodoInput, "title_taken">`): with only the input, the code is a plain `string` and the handler is refused.
- `createMutationHandler` (`mutaflow/http`) checks the codes the same way.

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
- Cancelling a run whose action was already called aborts the `signal` the action got (`context.signal`). An action that stops on it, such as a `fetch` with that signal, ends the run as `cancelled` and rolls back its update. A Server Action cannot be stopped once sent: the run waits for its answer and ends with it, so a change the server made stays on screen.
- Runs are scheduled per flow across all components, and runs with different keys never wait for each other.
- `defineMutation(...).client(action, { concurrency })` takes the same option.
- `useFlowForm` submissions of one form are already queued by React's `useActionState`; `concurrency` coordinates runs across forms and components.

### Recipe: a checkbox clicked quickly (`latest`)

Four quick clicks on a checkbox: Next.js would send four calls, one after another. With `latest` per todo, only the call in flight and the newest click reach the server, and the end state is the last click. Other todos do not wait. This is the toggle in [`examples/next-app`](https://github.com/javaquasar/mutaflow/tree/main/examples/next-app); its end-to-end test clicks four times and counts two calls:

```tsx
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

### Recipe: several flows on one list

Each `useOptimisticFlow` shows its pending updates over the state it is given. To show the updates of several flows on one list, give each hook the `state` of the one before: the last one has them all.

```tsx
function Todos({ todos }: { todos: Todo[] }) {
  const create = useOptimisticFlow(createTodoFlow, todos, { events });
  const toggle = useOptimisticFlow(toggleTodoFlow, create.state, { events });
  const remove = useOptimisticFlow(deleteTodoFlow, toggle.state, { events });

  return remove.state.map((todo) => <TodoRow key={todo.id} todo={todo} onToggle={toggle.run} onDelete={remove.run} />);
}
```

`useFlowForm(flow, { state })` returns its `state` the same way. [`examples/next-app`](https://github.com/javaquasar/mutaflow/tree/main/examples/next-app) chains a form, a toggle and a delete.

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

- When the store fails:
  - **Down when the call comes in:** the call throws and the handler does not run.
  - **Fails after the handler ran:** the caller gets the handler's answer all the same, and the store error is logged. The change was made, and an error would make the client roll it back and retry.
  - **The id while the handler runs:** it is claimed for `pendingTtlMs` (5 minutes), not `ttlMs`. If the server dies mid-call, or the result could not be stored, retries get `"mutation_in_progress"` until then, and the next one runs the handler again. Keep it longer than your slowest call. The [outbox](#offline-outbox) keeps sending until then; without it the run ends with that failure, and a new click is a new mutation.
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

Filter with `key` (needs `concurrency: { mode, key }` on the flow) or with `match: (input) => boolean`. Pass the same `events` store the flow runs with (`useFlow`, `useOptimisticFlow` and `useFlowForm` take it as `events`), or leave it out below a [`MutaflowProvider`](#settings-for-the-whole-app). Runs are told apart by the flow name, so give flows that share a store distinct names. Outside React, `getMutationState(events.getEvents(), flow, { key })` computes the same summary.

## Offline Outbox

A change made on a train should not be lost when the page reloads. `createMutationOutbox` records each run before its action is called. A run that fails without an answer from the server (offline, a timeout) ends with `queued: true` instead of rolling back for good, and the outbox sends it again later, after a reload too, with the same `mutationId`. With `idempotency` on the server, the mutation happens once however many times it is sent:

```ts
// lib/outbox.ts ("use client")
import { createIndexedDbOutboxStorage, createMutationOutbox } from "mutaflow/outbox";

export const outbox = createMutationOutbox({
  storage: createIndexedDbOutboxStorage(),
  flows: [createTodoFlow, deleteTodoFlow], // found again by name after a reload
  events,
  store, // queued changes stay on screen until they are sent
});
if (typeof window !== "undefined") outbox.start(); // now, when back online, and every 30 s

// component
const create = useFlow(createTodoFlow, { store, outbox });
const { pending, flush } = useOutbox(outbox); // "3 changes not saved yet. Retry"
```

[`MutaflowProvider`](#settings-for-the-whole-app) passes the store and the outbox to every hook.

- With `store`, a queued run keeps its optimistic update on screen until the outbox sends it: the list shows the change made offline, under a "not saved yet" badge if you like (`store.pendingLayers(target)`). After a reload the outbox shows the updates of its entries again. The update goes away only when the server answers with a failure, or the entry is discarded or dropped. Runs must use the outbox's `store`; `keepOptimistic: false` rolls queued runs back instead.
- With `useOptimisticFlow(flow, state, { outbox })`, or `useFlowForm` with `state` and `outbox`, a queued run keeps its update too: the hook shows the outbox entries of the flow over `state`, also after a reload. When an entry is sent, the revalidated `state` has the change; if the action does not revalidate it, pass [`refresh`](#other-frameworks-http).
- Only errors without an answer are queued. An answer, such as `actionFailure(...)`, invalid input or a conflict, ends the run as before: sending it again would fail the same way. Two answers leave the change undecided, and the entry stays: `"mutation_in_progress"` (the first call still runs, or its server died), and `"rate_limited"` for an entry the outbox sends again, which then waits at least `retryAfterMs`.
- One tab sends the entries at a time (a Web Lock), so two open tabs do not send the same change twice. A run that a tab is still waiting on is not sent by another tab either, until it fails without an answer, or for 30 s when that page is gone.
- With an undo window, the entry is recorded when the window opens and sent after it: a change the user did not take back is saved even if the page was closed within the window.
- An entry older than `maxAgeMs` (24 hours, the default `ttlMs` of `idempotency`) is dropped and reported to `onDrop`: the server may have forgotten its mutation id.
- Storages: `createIndexedDbOutboxStorage()` in the browser, `createLocalStorageOutboxStorage()`, and `createMemoryOutboxStorage()` for tests. Or implement `OutboxStorage` (`list`, `put`, `delete`). Inputs must survive structured clone (IndexedDB) or JSON (localStorage).
- A queued change the server refuses later (invalid input, a conflict) is gone from the outbox. `onFailure(entry, error)` tells you, with what the user entered in `entry.input`, often long after they left the form.
- `useFlow` returns the run with `queued: true`, and `useMutationState` reports the run as `queued` in `latest`. The event log has `flow:queued`.

### People who sign in: `owner`

On a computer two people use, Ann works offline and signs out, then Bob signs in. Without `owner`, the outbox sends Ann's changes when the connection is back, and the server saves them as Bob's. Say who is signed in:

```ts
export const outbox = createMutationOutbox({
  storage: createIndexedDbOutboxStorage(),
  flows: [createTodoFlow, deleteTodoFlow],
  owner: () => readCookie("user_id"), // your function; undefined when nobody is signed in
});
```

- A change is sent and shown only while the user who made it is signed in. Otherwise it waits in storage, and an entry older than `maxAgeMs` is dropped when its user is back. `flush()` counts the entries of others in `otherOwners`.
- Return the current value on each call, from something all tabs share. A user id kept in React state is out of date in a second tab, where Ann's page is still open after Bob signed in.
- After a sign-in or sign-out without a page load, call `outbox.refresh()`: the list and the optimistic updates change to the new user's.
- The inputs stay readable in the browser's storage. To leave nothing behind, `discard` each entry of `outbox.getSnapshot()` before the sign-out, and tell the user what is lost.
- A change queued with nobody signed in, or before you added `owner`, has no owner. It is not sent while somebody is signed in.

### After a deployment: `version` and `upgrade`

A change can wait up to a day, and the input schema may change meanwhile. The server then refuses the queued input. Raise `version` with such a change, and turn the old input into the new one:

```ts
export const outbox = createMutationOutbox({
  storage: createIndexedDbOutboxStorage(),
  flows: [createTodoFlow, deleteTodoFlow],
  version: 2,
  upgrade: ({ flowName, version, input }) => {
    // `version` is undefined for entries recorded before you used it.
    if (flowName !== "createTodo") return input;
    const { title, ...rest } = input as { title: string };
    return { ...rest, heading: title };
  },
});
```

- `upgrade` runs for entries with a lower version, or none, before they are shown and sent. It may run more than once for an entry, so keep it free of side effects.
- When it throws, the entry is not sent, and `onDrop` reports it once it is older than `maxAgeMs`.
- A tab that still runs the old code leaves entries of a newer version alone.
- With `idempotency`, a change the server had already received in its old shape is not made again: `onFailure` gets the code `idempotency_key_reused`, which here means that it was saved, or is being saved.

## Fewer Requests

### Coalescing

Autosave sends a request per keystroke; ten edits of one record made offline are ten requests later. `coalesce` merges runs started in quick succession into one call:

```ts
export const saveDraftFlow = saveDraft.client(saveDraftAction, {
  coalesce: {
    key: (input) => input.id,                             // only edits of the same draft
    merge: (earlier, later) => ({ ...earlier, ...later }), // the later fields win
    delayMs: 500,                                          // send when typing pauses for 500 ms
    maxWaitMs: 5_000,                                      // but at least every 5 s
  },
  optimistic: { target: "draft", apply: (draft, input) => ({ ...draft, ...input }) },
});
```

- The first run waits for the quiet period; runs that start meanwhile have their input merged into it and end with its outcome (`status`, `data`, `error`). Every run shows its optimistic update at once.
- Only the merged input is sent, once. When it fails, every merged run fails and rolls back; with an outbox, the merged runs are one entry.
- Cancelling the run that waits to send cancels the runs merged into it. A run merged into another cannot be cancelled on its own any more.
- `delayMs` defaults to 0: only runs started in the same tick are merged. `key` defaults to the flow's concurrency key.

### Batching

Next.js sends the server actions of a page one after another, so ten quick changes to different records are ten round trips. `createActionBatcher` sends calls made at about the same time in one server action call:

```ts
// app/actions.ts
"use server";
export const todoBatch = createBatchAction({ renameTodo: renameTodoAction, toggleTodo: toggleTodoAction });

// lib/flows.ts ("use client")
const batcher = createActionBatcher(todoBatch, { delayMs: 20 });
export const renameTodoFlow = renameTodo.client(batcher.action("renameTodo"));
export const toggleTodoFlow = toggleTodo.client(batcher.action("toggleTodo"));
```

- Each call runs through its own action on the server, in order, with its validation, precondition, idempotency and invalidations, and keeps its own mutation id.
- The calls are not a transaction: a failure of one does not undo the others. A call whose action threw rejects with `BatchCallError` (no details), and the flow may retry it.
- `maxSize` (25) sends at once when that many calls are collected; `createBatchAction` refuses batches over `maxItems` (50) and answers unknown names with code `"unknown_action"`.

## Optimistic Layers

In `createResourceStore`, the optimistic update of each run in flight is a layer over the confirmed value, not a write over it. Fresh data from the server is set under the layers, so a change that is still on its way stays on screen:

```ts
const store = createResourceStore({ todos });
toggle.run({ id: "a", done: true }, { store });   // a layer: "a" shows as done

// A refetch lands before the toggle is answered:
store.set("todos", freshTodosFromServer);         // "a" still shows as done, the fresh titles show too

store.get("todos");          // fresh data with the pending toggle on top
store.getConfirmed("todos"); // fresh data only
store.pendingLayers("todos"); // 1
```

- A run that fails takes away only its own layer. The updates of other runs in flight stay, also when the failed run was older.
- A run that succeeds folds its layer into the confirmed value; `reconcile.onSuccess` (on the same resource) and `optimistic.onSuccess` then get the confirmed value with this run's update, without the updates of runs still in flight.
- A layer that no longer applies to fresh data (its `apply` throws, e.g. the item was deleted) is skipped.
- `store.update(target, fn)` changes the confirmed value: `fn` gets it without the layers, and the layers are applied again on top.
- A flow with a custom `optimistic.rollback` keeps the older way: the store value is written and its rollback writes it back.
- With React's `useOptimistic` (`useOptimisticFlow`), React applies the pending updates over new server data itself.

### One change on several resources

A todo may be in a list, on its own page and in a counter. `also` lists the other resources a change shows on. They are confirmed together, and a run that fails is taken back from all of them:

```ts
const setDoneFlow = setDone.client(setDoneAction, {
  optimistic: {
    target: todosKey, // defineResource<Todo[]>("todos")
    apply: (todos, input) => todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)),
    also: (input) => [
      optimistic.patch(defineResource<Todo>(`todos:${input.id}`), (todo) => ({ ...todo, done: input.done })),
      optimistic.patch(openCountKey, (count) => count + (input.done ? -1 : 1)),
    ],
  },
});
```

- `also` gets the input, so a target can depend on it. `optimistic.patch(target, apply)` types the value by the target; helpers such as `optimistic.remove({ target, match })` and plain `{ target, apply, onSuccess }` objects work too.
- A resource that is not loaded is left alone.
- With TanStack Query, [`queriesTarget`](#tanstack-query-and-swr) stands for every query under a key, such as a list with each of its filters.
- `also` is for a store (`useFlow` with `store`), with or without an outbox. `useOptimisticFlow` shows only the `state` it is given.

## Temporary Ids

A todo created optimistically shows at once, and the user may tick it before the server has answered. The toggle then needs the id the server is about to give the todo. Give the new item a temporary id with `createTempId()`, and tell the create flow where the temporary id and the real id are:

```ts
// lib/flows.ts ("use client")
import { createTempId } from "mutaflow";

export const createTodoFlow = createTodo.client(createTodoAction, {
  tempId: { from: (input) => input.id, to: (result) => result.id },
  optimistic: optimistic.insert({ item: (input) => ({ id: input.id, title: input.title, done: false }) }),
});

// component
const id = createTempId();               // "tmp_k2x9a7…"
create.run({ id, title: "Milk" });
toggle.run({ id, done: true });          // waits for the create, then is sent as { id: "42", done: true }
```

- A run whose input holds a temporary id (anywhere in plain objects and arrays) waits after its optimistic update, until the run that creates the id succeeds. Its action, its contract and the events from then on get the real id.
- If the create fails or is undone, the runs that use its id fail with `DependencyError` (`reason: "failed"`) and roll back their optimistic updates.
- With an outbox, a create that is queued offline queues the runs that use its id too (`reason: "queued"`). The outbox sends the create first and the others with the real id, also after a reload: the real id is written into the queued entries.
- `useResolvedId(id)` from `mutaflow/react` re-renders with the real id when it arrives, e.g. for a link; `resolveTempId(id)` reads it once.
- The server must accept the temporary id in the create input (and ignore it, or store it). Only whole strings equal to a temporary id are replaced.
- Runs share one registry of temporary ids by default. Pass `ids: createIdRegistry()` to `runFlow` and `createMutationOutbox` to keep tests apart.

## Server Guards

A server action is a public endpoint. `createMutationAction` (and `withFlowContract`, and `createMutationHandler` for HTTP) take the checks every mutation needs, next to its contract:

```ts
// app/actions.ts
"use server";
export const deleteTodoAction = createMutationAction(deleteTodo, (input, _call, { user }) => db.deleteTodo(input.id, user.id),
  { revalidateTag, updateTag, revalidatePath },
  {
    // Who calls: resolved once per call, typed, and passed to every check and the handler.
    ctx: async () => {
      const user = await currentUser();
      return user ? { user } : actionFailure({ code: "unauthorized", message: "Sign in first." });
    },
    // Who may: false is a failure with code "forbidden"; or return your own actionFailure.
    authorize: async (input, _call, { user }) => (await db.todoOwner(input.id)) === user.id,
    // How often: 30 deletes a minute per user, shared by every server instance.
    rateLimit: { limiter: createRedisRateLimiter(redis), limit: 30, windowMs: 60_000, key: (_input, _call, { user }) => user.id },
    // What happened and who did it: one entry per call, with the user and the id of the todo but not the rest of the input.
    audit: { write: (entry) => auditLog.insert(entry), actor: ({ user }) => user.id, input: (input) => ({ id: input.id }) },
    idempotency: { store: idempotencyStore, scope: (_input, { user }) => user.id },
  },
);
```

- `ctx` resolves what every check needs once per call, so `auth()` is not called in each of them. Its type follows from what it returns: the handler, `authorize`, `rateLimit.key`, `precondition.current` (each after the call's context) and `idempotency.scope` (after the input) get it typed. An `ActionFailure` from it ends the call before anything else runs. For HTTP, `createMutationHandler` passes it the `Request`: `ctx: async (request) => ({ user: await userFrom(request) })`.
- Order: `ctx` first; then the rate limit, on the raw input; then validation; then `authorize`, the precondition and the handler, on the validated input.
- A call over the limit is answered with code `"rate_limited"` and `retryAfterMs`; the flow fails without retrying, and `error.retryAfterMs` says when to try again. With `waitOnRateLimit: true` on the flow (or `mutation.client(action, { waitOnRateLimit: true })`), the run waits that long instead, keeps its optimistic update, and is sent again with the same mutation id: at most 10 s at a time and twice per run, or what `{ maxWaitMs, maxWaits }` say. Over HTTP it is a 429 with `Retry-After`, `"forbidden"` is a 403 and `"unauthorized"` a 401.
- Audit entries: `{ action, mutationId, actor, outcome, code, at, durationMs, traceparent, input }`, where `outcome` is `success` (with the code `invalid_output` when its result could not be sent), `replayed` (a retry answered from the idempotency store), `failure` (with its `code`, also `forbidden` and `rate_limited`) or `error` (the handler threw). `actor` is what `audit.actor` read from `ctx`; a call that `ctx` refused has none. A `write` or `actor` that throws is logged and does not change the answer.
- To keep the audit write (and the `broadcast` of `mutaflow/realtime`) out of the response time, pass `after` from `next/server`: `createMutationAction(deleteTodo, handler, cache, { after, audit })`. They then run after the response is sent, with the same entry; without it the action waits for them. In `createActionClient({ after, audit })` it is set once for every action.
- A limit is counted per action: two actions with the same limiter and key do not share their count, so the key needs no action name.
- Limiters: `createMemoryRateLimiter()` for tests and one server, `createRedisRateLimiter(client)` from `mutaflow/redis` (one atomic script per call), or your own `RateLimiter` (`hit(key, limit, windowMs)`). A limiter that throws (Redis down) makes the call throw, and the handler does not run.

### Unexpected errors

A thrown error that is not an expected failure (a bug, the database down) reaches the client as Next.js's generic error, its message hidden in production. `handleError` sees it first: report it, and return an `actionFailure` to answer with a message the user can read:

```ts
createMutationAction(createTodo, insertTodo, cache, {
  ctx: async () => ({ userId: (await currentUser())?.id }),
  handleError: (error, { action, mutationId, ctx }) => {
    logger.error({ error, action, mutationId, user: ctx?.userId });
    return actionFailure({ code: "internal", message: "Something went wrong. Try again." });
  },
});
```

- Return nothing to rethrow the error as before. A `handleError` that throws is logged, and the original error is rethrown.
- `redirect()`, `notFound()` and Next.js's other control-flow errors never reach it, and neither do expected failures (`actionFailure`, a thrown `FlowActionError`).
- `info.input` is the input as it was sent, not yet validated; `info.ctx` is what `ctx` resolved, if it did. The call is audited as an `error`, with the code of the answer.
- It works the same in `createMutationHandler` (`mutaflow/http`) and in `createActionClient`, where it is shared by every action.

### One client for the app's actions

Most actions of an app share the cache bindings, who calls, the audit log and the rate limit. `createActionClient` declares them once, and `extend` adds to them, each `ctx` getting the one before. It is experimental: its options may still change in a 1.x minor release (see [STABILITY](https://github.com/javaquasar/mutaflow/blob/main/docs/STABILITY.md)); `createMutationAction` is the stable way to write the same action.

```ts
// lib/actions.ts (server)
import { createActionClient } from "mutaflow/next/server";

export const action = createActionClient({
  cache: { revalidateTag, updateTag, revalidatePath },
  audit: { write: (entry) => auditLog.insert(entry) },
});

export const userAction = action.extend({
  ctx: async () => {
    const user = await currentUser();
    return user ? { user } : actionFailure({ code: "unauthorized", message: "Sign in first." });
  },
  audit: { write: (entry) => auditLog.insert(entry), actor: ({ user }) => user.id },
});

export const adminAction = userAction.extend({
  ctx: (ctx) => (ctx.user.admin ? { ...ctx, admin: true } : actionFailure({ code: "forbidden" })),
});
```

```ts
// app/actions.ts
"use server";
export const deleteTodoAction = userAction.mutation(deleteTodo, (input, _call, { user }) => db.deleteTodo(input.id, user.id), {
  authorize: async (input, _call, { user }) => (await db.todoOwner(input.id)) === user.id,
});
```

- `client.mutation(mutation, handler, options)` is `createMutationAction` with the client's cache bindings, `ctx` and options. The handler and the action's checks get the client's context, typed, and the mutation's declared failure codes still hold.
- The ctx chain runs in order, once per call; a failure from any of them ends the call before anything else. The next context must keep what the one before had (`{ ...ctx, admin }`), so the checks of the client before it still type-check.
- Options of an action replace the client's, and options of `extend` replace its parent's, except:
  - `authorize`: the parent's runs first, then the next one;
  - `idempotency`, `audit` and `rateLimit`, which are merged field by field. The client can give the shared part (`rateLimit: { limiter, key }`, `idempotency: { store, scope }`), and an action gives only what differs (`rateLimit: { limit: 5, windowMs: 10_000 }`, `idempotency: { waitMs: 15_000 }`). An action whose merged options still miss a required field throws when it is created.

## Multi-step Mutations (Sagas)

A checkout reserves stock, charges the card and confirms the order. If the confirmation fails, the charge must be refunded and the stock released; if the server dies after the charge, a retry must not charge again. `mutaflow/saga` runs such mutations step by step, with a compensation for each step, and keeps the progress per mutation id:

```ts
// lib/checkout.ts (server)
import { createSagaRunner, defineSaga } from "mutaflow/saga";
import { createRedisSagaStore } from "mutaflow/redis";

const checkout = defineSaga<CheckoutInput, { orderId: string }, "out_of_stock" | "card_declined">({
  name: "checkout",
  steps: [
    { name: "reserve", run: ({ input }) => stock.reserve(input.items), compensate: ({ result }) => stock.release(result) },
    { name: "charge", run: ({ input }) => payments.charge(input.card, input.total), compensate: ({ result }) => payments.refund(result) },
    { name: "confirm", run: ({ input, results }) => orders.confirm(input.orderId, results.charge) },
  ],
  result: (results) => ({ orderId: results.confirm.id }),
});

export const runCheckout = createSagaRunner(checkout, { store: createRedisSagaStore(redis) });

// app/actions.ts
"use server";
export const checkoutAction = createMutationAction(checkoutMutation,
  (input, context) => runCheckout(input, { mutationId: context?.mutationId, scope: input.userId }),
  { revalidateTag, updateTag, revalidatePath },
  { idempotency: { store: idempotencyStore, scope: (input) => input.userId } },
);
```

- When a step returns `actionFailure(...)` (card declined) or throws, the steps done before it are compensated in reverse order, and the saga returns the step's failure, or code `"saga_failed"` for a thrown error. Error messages stay on the server; see them in `onStep`.
- The progress is saved after every step. A retry with the same mutation id skips the steps that are done and goes on from the one it stopped at; a retry of a saga that ended returns its result or failure.
- The progress is saved after a step ran. A server that dies between the two makes the retry run that step again, so write steps, like compensations, to be safe to run twice: pass the mutation id to the payment provider as its idempotency key, or insert under it with `ON CONFLICT DO NOTHING`.
- Only the steps that finished are compensated, not the one that failed. If a step can fail after it had an effect (a charge that timed out), check for that in the step and undo it there.
- A compensation that throws stops the compensating; the progress is kept, and a retry compensates the rest. Write compensations that are safe to run twice.
- Pass a `scope`, usually the user, as for `idempotency`. Mutation ids come from the client: without one, a call with another user's mutation id gets that user's result instead of running its own saga.
- The third type argument lists the failure codes the steps return, as on the mutation (`defineMutation<Input, Result, "out_of_stock" | "card_declined">`); a thrown error is `"saga_failed"`.
- `runCheckout.status(mutationId, { scope })` returns each step's state (`pending`, `done`, `compensated`), e.g. for a status page that polls a server action. On the client, the run's id is `result.mutationId`.
- A failed saga changed data too: its compensations undid steps. Give the mutation `invalidateOnFailure` with the tags its reads use (see [One Definition per Mutation](#one-definition-per-mutation)).
- Stores: `createMemorySagaStore()` for tests and one server, `createRedisSagaStore(client)` from `mutaflow/redis`, or your own `SagaStore` (`get`, `set` with a TTL).
- `createMutationAction` and `withFlowContract` handlers get the call's context as their second argument; pass its `mutationId` to the saga. With `idempotency`, a retry that arrives while the saga runs waits for it.

## Postgres Instead of Redis

Idempotent retries, sagas and rate limits need a store every server instance shares. `mutaflow/postgres` keeps them in tables of the database the app already has, so there is no Redis to run:

```ts
import { Pool } from "pg";
import {
  createPostgresIdempotencyStore,
  createPostgresRateLimiter,
  createPostgresSagaStore,
  ensurePostgresSchema,
} from "mutaflow/postgres";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
await ensurePostgresSchema(pool); // or put postgresSchema() in a migration

export const renameTodoAction = createMutationAction(renameTodo, handler, { revalidateTag }, {
  idempotency: { store: createPostgresIdempotencyStore(pool), scope: (input) => input.userId },
  rateLimit: { limiter: createPostgresRateLimiter(pool), limit: 30, windowMs: 60_000, key: (input) => input.userId },
});
export const runCheckout = createSagaRunner(checkout, { store: createPostgresSagaStore(pool) });
```

- `claim` is one `INSERT ... ON CONFLICT DO UPDATE ... WHERE expired` on the primary key, so of two requests with the same mutation id only one runs the mutation. The rate limit is one atomic upsert per call.
- Any client with `query(text, values)` works: `pg`, PGlite, Neon, Vercel Postgres. For postgres.js pass `(text, values) => sql.unsafe(text, values)`. The package does not depend on a client.
- Table names default to `mutaflow_idempotency`, `mutaflow_sagas`, `mutaflow_rate_limits` and `mutaflow_invalidations` (realtime, below); pass `tables` to change them, with a schema if you like (`"app.idempotency"`). Expired rows are ignored; `prunePostgresStores(pool)` deletes them, e.g. from a cron job.
- `ensurePostgresSchema` may run at every start, on several servers at once.
- With `pg`, add `pool.on("error", (error) => console.warn(error))`: when the database closes an idle connection (a restart, a failover), Node ends the process if nobody listens.
- [examples/postgres-app](https://github.com/javaquasar/mutaflow/tree/main/examples/postgres-app) is a shop on two servers and one database, with a purchase as a saga; its tests drop the connections and kill a server after the charge.
- The stores pass `idempotencyStoreConformance` from `@mutaflow/testkit`, and CI checks them against Postgres 13 and 17.

## Realtime: Other Users' Changes

When Ann renames a todo, Bob's open page still shows the old title until he reloads. `mutaflow/realtime` sends the invalidations of each successful mutation to the other browsers over Server-Sent Events, and they refresh what shows the data. Ann's own browser recognizes her mutation by its mutation id and does not refresh twice.

```ts
// lib/realtime.ts (server)
import { createInvalidationHub } from "mutaflow/realtime";

export const hub = createInvalidationHub();

// app/actions.ts ("use server")
export const renameTodoAction = createMutationAction(renameTodo, handler, { revalidateTag, updateTag }, {
  idempotency: { store },
  broadcast: hub.publish,
});

// app/api/invalidations/route.ts
export const dynamic = "force-dynamic"; // with cacheComponents: `await connection()` in GET instead
export const GET = (request: Request) => hub.sseResponse(request, {
  // Optional: only what this user may know about.
  filter: (message) => message.invalidations.every((entry) => !entry.value.startsWith("admin:")),
});
```

```tsx
// app/live-refresh.tsx ("use client")
import { subscribeToInvalidations } from "mutaflow/realtime";

export function LiveRefresh() {
  const router = useRouter();

  useEffect(() => subscribeToInvalidations({
    url: "/api/invalidations",
    events, // this browser's event store: its own mutations are skipped
    onInvalidate: () => router.refresh(),
    onReset: () => router.refresh(),
  }), [router]);

  return null;
}
```

- `broadcast` is called once per mutation that succeeded and invalidated something, and not again for a retry answered from the idempotency store. After a failure it is called with the tags of `invalidateOnFailure`, if the mutation has it: others may have seen the item a failed purchase took and put back. A broadcast that throws is logged; the answer does not change.
- A page is connected a moment after the server rendered it. To get the changes made in between too, read `await hub.position()` before the data of the page, and pass it as `since`:

  ```tsx
  // page.tsx (server)
  export default async function Page() {
    const since = await hub.position(); // before the data
    const todos = await getTodos();
    return <><TodoList todos={todos} /><LiveRefresh since={since} /></>;
  }

  // LiveRefresh.tsx ("use client")
  export function LiveRefresh({ since }: { since: string }) {
    const router = useRouter();
    const [from] = useState(since); // the first one: a refresh renders a new position
    const refresh = () => router.refresh();
    useEffect(() => subscribeToInvalidations({ url: "/api/invalidations", since: from, events, onInvalidate: refresh, onReset: refresh }), [router, from]);
    return null;
  }
  ```

  Works with Server-Sent Events and `pollingSource`; WebSockets, Pusher and Ably need one more option ([below](#on-serverless-hosts)). A server that does not know the position (another instance that has just started) answers with a reset, so pass `onReset`.
- Next.js may keep an old page after a change if it caches the whole page: when it starts to render the page before the change and ends after it, it stores the old page as the newer one, until the next invalidation. Seen on Next.js 16.5 when several people change the same list at once. For lists many people change, render the page for each request (`await connection()`).
- Each message carries `action`, `invalidations`, `mutationId` and `at`. `subscribeToInvalidations` skips messages whose mutation id is one of this browser's runs, and calls `onInvalidate(invalidations, message)` for the others, e.g. to refresh only when a tag on screen changed.
- The stream starts with its position and sends an `id` with every message. A browser that reconnects sends `Last-Event-ID` and gets the messages it missed, also when it had received none before it dropped; when they are no longer kept (`replay`, default 100), it gets a `reset` event: refresh everything.
- Several server instances: pass a transport that reaches all of them. `createRedisInvalidationTransport(client, subscribe)` from `mutaflow/redis` uses Redis pub/sub; give it a connection of its own for subscribing (see `RedisSubscribe` for ioredis and node-redis).

```ts
import Redis from "ioredis";
import { createRedisInvalidationTransport } from "mutaflow/redis";

const redis = new Redis(process.env.REDIS_URL!);
const subscriber = new Redis(process.env.REDIS_URL!);

export const hub = createInvalidationHub({
  transport: createRedisInvalidationTransport(redis, (channel, listener, onGap) => {
    const onMessage = (from: string, text: string) => { if (from === channel) listener(text); };
    // Redis keeps nothing for a connection that is down: after a reconnect, browsers refresh.
    let dropped = false;
    const onClose = () => { dropped = true; };
    const onReady = () => { if (dropped) { dropped = false; onGap(); } };
    subscriber.on("message", onMessage).on("close", onClose).on("ready", onReady);
    subscriber.subscribe(channel).catch(() => {});
    return () => {
      subscriber.off("message", onMessage).off("close", onClose).off("ready", onReady);
      subscriber.unsubscribe(channel).catch(() => {});
    };
  }),
});
```

- Messages published while the subscriber's connection is down are lost: Redis pub/sub keeps nothing. Call `onGap` once it is back, and the hub sends browsers a `reset` (refresh everything). `RedisSubscribe` shows the same for node-redis. The transport first waits until the channel delivers again: it publishes a short probe on it, and does the same when it subscribes for the first time.
- Catch the promises of `subscribe` and `unsubscribe`. One that rejects while Redis is down, unhandled, stops the Node process.

Or without Redis, with Postgres LISTEN/NOTIFY: `createPostgresInvalidationTransport(pool, connect)` from `mutaflow/postgres`, where `connect` opens a `pg.Client`. When that connection drops, the transport opens a new one, and the hub sends browsers a `reset`, since messages sent meanwhile are lost. A message over NOTIFY's 8000-byte limit is sent in parts, each with some of its invalidations.

### On Serverless Hosts

A serverless function cannot keep a stream open, and its instances share no memory. There the browser polls, or listens to a hosted service:

```ts
// Every instance writes invalidations to a table; browsers ask for what is new.
export const hub = createInvalidationHub({ log: createPostgresInvalidationLog(pool) });
export const GET = (request: Request) => hub.pollResponse(request); // app/api/invalidations/route.ts

// In the browser:
subscribeToInvalidations({ source: pollingSource("/api/invalidations", { intervalMs: 5000 }), events, onInvalidate: () => router.refresh() });
```

- `pollingSource` asks every `intervalMs`. One tab of the browser polls for all of them (Web Locks and `BroadcastChannel`; `tabs: false`, or without them, each tab polls and pauses while hidden), and when it closes another takes over. After failed polls (offline, 5xx) it waits longer each time, with jitter, up to `maxIntervalMs` (60 s). Without `since`, its first answer only sets the cursor. `prunePostgresStores` deletes invalidations older than an hour; a browser away longer gets `onReset` (pass the same age as `maxAgeMs` to the log if you change it). `createMemoryInvalidationLog()` does the same in one process.
- The Postgres log hands out messages in the order their transactions ended, and only once every earlier transaction has ended, so a message that commits late is not skipped. A transaction left open for long anywhere in the database holds messages back until it ends.
- Hosted pub/sub: publish with `broadcast: (message) => pusher.trigger("invalidations", "invalidate", message)` (or Ably's `channel.publish`), and listen with `source: pusherSource(pusher.subscribe("invalidations"))` or `ablySource(ably.channels.get("invalidations"))`. The service does not know what changed before the page subscribed. To get that too, publish through a hub with a log and pass its `pollResponse` route as `catchUpUrl`; the page asks it once from `since`, and with Pusher again after each reconnect:

  ```ts
  export const hub = createInvalidationHub({
    log: createPostgresInvalidationLog(pool),
    transport: { publish: async (message) => { await pusher.trigger("invalidations", "invalidate", message); }, subscribe: () => () => {} },
  });

  // In the browser:
  const source = pusherSource(pusher.subscribe("invalidations"), { catchUpUrl: "/api/invalidations" });
  subscribeToInvalidations({ source, since, events, onInvalidate: refresh, onReset: refresh });
  ```

- WebSockets: `hub.webSocket(socket)` on runtimes that accept them (Bun, Deno, Cloudflare, `ws`), with `source: webSocketSource(url)` in the browser. It reconnects, waiting from `reconnectMs` (1 s) up to `maxReconnectMs` (30 s) with jitter, and then calls `onReset`. For `since`, pass the URL of the request: `hub.webSocket(socket, { url: request.url })`.
- A message that arrives twice, by two routes or a replay, is applied once.

## React Native and Expo

mutaflow runs on React Native as it is. Without `navigator.locks`, the outbox and `tabs` concurrency apply within the app, which is one "tab"; `createTabSync` is not needed. `mutaflow/react-native` adds what the browser had:

```ts
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import { AppState } from "react-native";
import { appStateTrigger, createAsyncStorageOutboxStorage, netInfoTrigger } from "mutaflow/react-native";

export const outbox = createMutationOutbox({ storage: createAsyncStorageOutboxStorage(AsyncStorage), flows, store });

useEffect(() => outbox.start({ triggers: [netInfoTrigger(NetInfo), appStateTrigger(AppState)] }), []);
```

- `createAsyncStorageOutboxStorage(AsyncStorage)` or `createMmkvOutboxStorage(new MMKV())` keep the entries, one key per entry, when the app is closed. Inputs must be JSON. `prefix` separates outboxes. AsyncStorage keeps an index of the entries under `<prefix>#index`, so reading the outbox does not list every key of the app.
- `netInfoTrigger(NetInfo)` flushes when the device goes from offline to online; `appStateTrigger(AppState)` when the app comes back to the foreground, since timers do not run in the background. Either sends entries without waiting for their backoff.
- Queued changes stay on screen after a restart, as in the browser.
- Checked against the real AsyncStorage 3, NetInfo 12 and MMKV 4 (their types and test mocks) in [examples/react-native](https://github.com/javaquasar/mutaflow/tree/main/examples/react-native); AsyncStorage 1 and 2 (`multiGet`) work too. Not run on a device in CI.
- Hermes has no `crypto.randomUUID`: mutation ids fall back to `crypto.getRandomValues`. Add `react-native-get-random-values` (imported first): without it ids come from `Math.random`, which may repeat across devices, and mutaflow warns once.

## Several Tabs

`createTabSync` shares the mutation events of a tab with the other tabs of the site over a `BroadcastChannel`. Their runs show in `useMutationState`, devtools and `getMutationState`: "Paying…" shows in every tab that has the order open, not only the one where the user clicked.

```ts
// lib/client-store.ts ("use client")
import { createTabSync } from "mutaflow/tabs";

export const events = createMutationEventStore();
if (typeof window !== "undefined") createTabSync({ events });
```

To keep tabs from running the same mutation at once, add `tabs: true` to the flow's concurrency. It uses the Web Locks API; where it is missing, the mode applies within the page:

```ts
export const payFlow = pay.client(payAction, {
  concurrency: { mode: "drop", key: (input) => input.orderId, tabs: true },
});
```

- With `"drop"`, a payment in flight in one tab skips a click in another (`MutationSkippedError` with reason `"busy"`). With `"queue"` and `"latest"`, tabs take turns.
- Runs of other tabs have `origin` set to that tab's id. They are added to the log without going through this tab's sinks, so OpenTelemetry and Sentry see each run once.
- A new tab learns the runs in flight in the others. When a tab is closed, the others end its runs in flight as cancelled (`TabClosedError`). Each tab holds a Web Lock while it is open, and the browser lets it go however the tab ends, so this also happens when a tab crashes or the browser discards it and it never said goodbye.
- Inputs and results are sent to the other tabs of the same origin, as they are kept in each tab's log.

## Conflicts

Two people edit the same record: without a check, the second save silently overwrites the first. Give the mutation a `version` field and the server action a `precondition`. An edit made on an old version is answered with a conflict that carries the record as it is now, before the handler runs:

```ts
// lib/mutations.ts
export const renameTodo = defineMutation({
  name: "renameTodo",
  input: renameTodoInput, // { id, title, version }
  version: { read: (input) => input.version, write: (input, version) => ({ ...input, version }) },
});

// app/actions.ts
"use server";
export const renameTodoAction = createMutationAction(renameTodo, async (input) => {
  const todo = await db.renameTodo(input); // UPDATE ... WHERE id = $1 AND version = $2
  return todo ?? conflictFailure({ expectedVersion: input.version, currentVersion: (await db.todo(input.id))?.version ?? null });
}, { revalidateTag, updateTag, revalidatePath }, {
  idempotency: { store },
  precondition: { current: async (input) => { const todo = await db.todo(input.id); return todo && { version: todo.version, value: todo }; } },
});

// component
const conflict = getConflict(rename.error); // { expectedVersion, currentVersion, current }
if (conflict) {
  // Show theirs next to mine; "Keep mine" saves the edit over the change:
  rename.run(renameTodo.rebase(input, conflict));
}
```

- A conflict is an answer (`code: "conflict"`): it is not retried and the outbox does not queue it.
- A record that was deleted is a conflict with `currentVersion: null`; `rebase` throws for it.
- An edit without a version is refused with `code: "precondition_required"` unless the precondition says `required: false`.
- The precondition runs after `idempotency`: a retry of an edit that was saved gets the saved result, not a conflict with its own change. It is a fast path; keep the write itself conditional, as another request can change the record between the check and the write.
- `withFlowContract` takes `precondition` too, with `expected` to read the version from the input. `checkPrecondition(precondition, input)` runs the same check anywhere.

### Merging instead of asking

Most conflicts are not real: one user renamed the note, the other pinned it. `mutation.merge(input, conflict, base)` merges the edit with the record as it is now, field by field, from `base`, the record the user loaded. Only fields both changed differently are left to the user:

```tsx
const conflict = getConflict(save.error);

if (conflict) {
  const { input: merged, clean, conflicts } = updateNote.merge(edit, conflict, loadedNote, {
    strategies: { tags: mergeStrategies.union(), body: mergeStrategies.text() },
  });

  if (clean) {
    save.run(merged); // on the current version, with both changes
  } else {
    // Ask only about these: [{ path: "title", base, mine, theirs }]
    showChoices(conflicts, merged);
  }
}
```

- Plain objects merge field by field at any depth (`"address.city"`); strings, arrays and dates as a whole.
- A field changed the same way on both sides is not a conflict. A conflicting field holds the saved value in `merged` until the user picks.
- Strategies by path: `mergeStrategies.union()` (arrays as sets: additions and removals of both sides), `text()` (line by line; a conflict only when both changed the same lines), `max()`, `mine()`, `theirs()`, or a function of yours that returns `unresolved` when it cannot merge.
- `merge` needs `version` on the mutation and `current` in the conflict: give the precondition's `current` a `value`. `mergeChanges({ base, mine, theirs })` merges any two objects without a mutation.

## Cache Coverage

Mutations invalidate tags and paths, and reads cache by them; a typo in a tag means a page that never refreshes. `cacheTags(...)` gives a read the same strings the mutations invalidate, from the typed registry:

```ts
// app/todos/page.tsx
const getTodos = unstable_cache(loadTodos, ["todos"], { tags: cacheTags(registry.tags.todos.list()) });
```

`checkContractCoverage` from `@mutaflow/testkit` checks the whole contract in a test: every read is refreshed by some mutation, and every invalidation reaches a read. See the testkit README.

## Record and Replay

A race seen in production is hard to reproduce. Devtools has **Export recording**, or call `createRecording(events)`: the runs of the page, in order, with their inputs, results and errors. `replayRecording` from `@mutaflow/testkit` runs them again in a test against the flow code of now, with the recorded answers in the recorded order, and compares the events:

```ts
const recording = createRecording(events, { flowNames: ["renameTodo"] }); // JSON.stringify it for a bug report

// test
const replay = await replayRecording(recordingJson, { flows: [renameTodoFlow], store: createResourceStore(initialState) });
expectReplayToMatch(replay);                    // the flows behave as recorded
assert.equal(replay.store.get("todo:t1").title, "Soy milk"); // and leave the right state
```

- Inputs and results are user data. Leave them out with `includeData: false` (the recording then cannot be replayed), or mask fields with `redact`.
- Events of other tabs are left out; each tab records its own runs.

To find such races before users do, `fuzzRaces` from `@mutaflow/testkit` runs the mutations of a screen in hundreds of random orders of answers, lost responses and cancels against a fake server, and checks an invariant such as "the screen ends with what the server has". A failing case comes with a seed and a recording to replay:

```ts
const result = await fuzzRaces({
  setup: () => ({ store: createResourceStore({ todo }), server: { renameTodo: (input) => db.rename(input) } }),
  operations: (random) => [1, 2, 3].map(() => ({ flow: renameTodoFlow, input: { title: random.pick(titles) } })),
  invariant: ({ store }) => assert.equal(store.get("todo").title, db.title),
  faults: { lostResponse: 0.05, cancel: 0.05 },
});
expectNoRaces(result);
```

## Fault Injection

`createFaultInjector()` makes the actions of a flow slow, offline, failing with a 5xx, losing their answer after the server saved the change, or answering with a conflict, to see how the screen behaves before users do. Install it in development; `@mutaflow/devtools` has a panel to set faults per flow and a time travel panel to step through the runs afterwards:

```ts
import { createFaultInjector, installFaultInjector } from "mutaflow";

export const faults = createFaultInjector();
if (process.env.NODE_ENV === "development") installFaultInjector(faults);

faults.set("renameTodo", { latencyMs: 2000, lostResponse: true });
faults.set("*", { offline: true, probability: 0.2 });
```

Offline, 5xx and lost answers fail with `InjectedFaultError` (retried, and queued by an outbox); a conflict fault is a `"conflict"` answer. See the devtools README for every option.

## Other Frameworks: HTTP

`mutaflow/http` runs a mutation behind any route that answers a Web `Request` with a `Response`: React Router actions and resource routes (7 and 8), TanStack Start server routes, Remix, Hono, or a Next.js route handler. The server half validates the input, checks the precondition, runs the handler once per mutation id and applies the contract, as `createMutationAction` does:

```ts
// app/routes/api.todos.rename.ts (React Router 7)
import { createMutationHandler } from "mutaflow/http";
import type { Route } from "./+types/api.todos.rename";

const handle = createMutationHandler(renameTodo, (input) => db.renameTodo(input), {
  idempotency: { store },
  precondition: { current: (input) => db.todoVersion(input.id) },
});
export const action = (args: Route.ActionArgs) => handle(args);

// or src/routes/api/todos/rename.ts (TanStack Start)
export const Route = createFileRoute("/api/todos/rename")({
  server: { handlers: { POST: ({ request }) => handle(request) } },
});

// client
import { createHttpAction } from "mutaflow/http";
export const renameTodoFlow = renameTodo.client(createHttpAction("/api/todos/rename"));
```

- The client sends `{ "input": ... }` as JSON with the run's mutation id (`x-mutaflow-mutation-id`) and `traceparent`, so retries and the outbox stay idempotent and traces connect.
- Answers: 200 `{ ok: true, result }`; a failure as 4xx `{ ok: false, failure }` (422 invalid input, 409 conflict, 428 precondition required), which the flow gets as a `FlowActionError` and does not retry; 500 without details when the handler throws (log it in `onError`).
- A network error or a 5xx throws `MutationHttpError`: the flow retries it, and an outbox queues it.
- Pass `cache` to purge a CDN or a server cache with the invalidations.
- Complete apps: [`examples/react-router-app`](https://github.com/javaquasar/mutaflow/tree/main/examples/react-router-app) and [`examples/tanstack-start-app`](https://github.com/javaquasar/mutaflow/tree/main/examples/tanstack-start-app).

**Load the page's data again with `refresh`.** The flow posts with `fetch`, which the router does not see, so its loaders do not run again on their own. Without `refresh`, a saved item disappears when its run ends:

```tsx
// React Router
const { revalidate } = useRevalidator();
const rename = useOptimisticFlow(renameTodoFlow, loaderData.todos, { refresh: revalidate });

// TanStack Router
const router = useRouter();
const rename = useOptimisticFlow(renameTodoFlow, todos, { refresh: () => router.invalidate({ sync: true }) });
```

- `useOptimisticFlow` and `useFlowForm` take it, from their options or from a [`MutaflowProvider`](#settings-for-the-whole-app) in the root route. It is called after each successful run, and after an outbox sent a queued one. The optimistic update stays, and the run is `pending`, until its promise resolves.
- TanStack Router needs `sync: true`: without it, `invalidate()` resolves before the loaders have run, and the page shows the old data in between.
- TanStack Router also shows new loader data at once, a moment before React drops the optimistic update. An `apply` that adds an item should skip it when the data already has it, or the item shows twice for that moment.
- Calling `revalidate()` in `onSuccess` is not the same: the run has ended by then, so the page shows the old data until the new data is there.
- A failed run does not call it. When a failure means that the data is stale (a record that was deleted), call `revalidate()` in `onError`.

**A form that works before JavaScript loads.** The handler reads form posts too, but it answers with JSON, which a browser would show as text. Let the form post to the page, whose action reads that answer:

```tsx
// app/routes/home.tsx (React Router)
export async function action(args: Route.ActionArgs) {
  const response = await handleCreateTodo(args); // createMutationHandler(createTodo, ...)
  const body = (await response.json()) as MutationResponseBody<Todo>;
  return body.ok ? redirect("/") : { failure: body.failure }; // actionData
}
```

In TanStack Start, the page's `POST` handler hands the failure to its loader with `next({ context: { failure } })`; the example does it. Until the page is hydrated, give the form `method="post"` and the URL of the page, and `form.action` of `useFlowForm` after that.

- **In a Next.js app, prefer a Server Action** (`createMutationAction`): Next.js refreshes the page after it and sends the fresh data with the answer (`updateTag`). A route handler does neither. If you use one, pass the `next/cache` functions as `cache`: `updateTag` is left out, because Next.js allows it only in Server Actions, and the tags are revalidated with `{ expire: 0 }` instead. Then call `router.refresh()` after a run succeeds. After several quick runs, a refresh may still get the data of an earlier one.

## TanStack Query and SWR

An app that already keeps its data in TanStack Query or SWR keeps it there. `mutaflow/query` and `mutaflow/swr` give flows a store over that cache: the optimistic update of each run is a layer over the cached data, a refetch lands under it, and a failed run takes back only its own update. The invalidations of a successful run refresh the matching queries.

```tsx
// TanStack Query
import { createQueryCacheStore, invalidateQueriesOnSuccess, queryTarget } from "mutaflow/query";

const store = createQueryCacheStore(queryClient);
invalidateQueriesOnSuccess(events, queryClient); // tag "todos" → invalidateQueries({ queryKey: ["todos"] })

const toggleTodoFlow = createFlow({
  name: "toggleTodo",
  action: toggleTodoAction,
  optimistic: { target: queryTarget<Todo[]>(["todos"]), apply: (todos, input) => toggle(todos, input) },
  invalidate: [{ kind: "tag", value: "todos" }],
});

const { data } = useQuery({ queryKey: ["todos"], queryFn: fetchTodos }); // shows the optimistic state
const toggleTodo = useFlow(toggleTodoFlow, { store, events });
```

```tsx
// SWR
import { useEffect } from "react";
import useSWR, { SWRConfig, useSWRConfig } from "swr";
import { createSwrStore, revalidateOnSuccess, useSwrStore } from "mutaflow/swr";

const store = createSwrStore();
<SWRConfig value={{ provider: store.provider }}><Todos /></SWRConfig>;

function Todos() {
  useSwrStore(store); // gives the store this SWRConfig's mutate
  const { mutate } = useSWRConfig();
  useEffect(() => revalidateOnSuccess(events, mutate), [mutate]);
  const { data } = useSWR<Todo[]>("/api/todos", fetchTodos);
  const toggleTodo = useFlow(toggleTodoFlow, { store, events }); // optimistic.target: "/api/todos"
  return <TodoList todos={data ?? []} onToggle={toggleTodo.run} />;
}
```

- `queryTarget(queryKey)` is the resource key of a query: `"todos"` for `["todos"]`, JSON for longer keys (`queryTarget(["todos", id])`). SWR keys must be strings.
- `queriesTarget(queryKey)` (TanStack Query) is every query whose key starts with `queryKey`, as one optimistic target: a list under each filter and page, those opened while the change is on its way included. `apply` runs for each, and gets its resource key as the third argument. For queries that hold something else, such as the page of the item, use [`also`](#one-change-on-several-resources). The recipe [One Change, Several Queries](recipes/several-queries.md) has both.
- By default a tag refreshes the query key it splits into at dots (`"todos.byId.t1"` → `["todos", "byId", "t1"]`), which TanStack Query matches as a prefix; SWR revalidates the key equal to the tag. Pass `queryKey(entry)` or `key(entry)` to map them yourself. Paths are skipped.
- An update for a query that has no data yet waits, and shows when the data lands. After an offline reload, the queued changes appear with the list, not as the list.
- An added item whose answer was lost can show twice until the retry: once from a refetch, once from its optimistic update. To avoid it, make the id in the browser, send it as part of the input, and skip the insert in `apply` when the list already has it.
- Both stores work with `useResource`, the outbox (queued changes stay in the cache until sent) and `useMutationState`. The modules do not import TanStack Query; `mutaflow/swr` needs `swr` 2.
- A complete app: [`examples/tanstack-query-app`](https://github.com/javaquasar/mutaflow/tree/main/examples/tanstack-query-app) has one list twice, with mutaflow and with `useMutation`, and buttons that make things go wrong in both.

## Bundle Size

The packages are ESM with `sideEffects: false`, and each feature is its own module, so an app pays only for what it imports. Measured minified and gzipped, with React as a peer:

<!-- size-table:start (npm run size -- --readme) -->
| Import | gzip |
|---|---|
| `createFlow`, `runFlow` | 6.6 kB |
| `useFlow`, `createResourceStore`, `useResource` | 8.2 kB |
| `useOptimisticFlow` | 8.5 kB |
| `defineMutation`, `createServerActionAdapter` (`mutaflow/next`) | 1.7 kB |
| `createMutationOutbox`, IndexedDB storage | 8.6 kB |
| `createQueryCacheStore` (`mutaflow/query`) | 2.1 kB |
| `MutaflowDevtools` overlay (`@mutaflow/devtools`) | 6.7 kB |
| everything in `mutaflow` | 11.2 kB |
<!-- size-table:end -->

The table is generated (`npm run size -- --readme`), and CI fails when it is out of date. CI also fails when an import grows past its budget (`scripts/bundle-budget.json`), or pulls in a module it does not import, such as record and replay or three-way merge, with esbuild or with Rollup. Run `npm run size` to see the numbers.

## Why Mutaflow

Calling a Server Action takes one line. The rest of the work starts when users click twice, lose the connection halfway through a save, edit in two tabs, or change a record a colleague just changed. Mutaflow handles that part.

- **One definition, both sides.** `defineMutation` holds a mutation's name, input schema and cache contract. The server action validates and invalidates with it, and the client flow reports exactly what the server refreshed. The ESLint plugin and the `mutaflow-contracts` CLI catch drift in CI.
- **Correct when users are not careful.**
  - Concurrency per key (`queue`, `drop`, `latest`) handles double clicks and autosave.
  - A lost response is retried with the same mutation id, so the server applies the change once.
  - A stale edit comes back as a conflict that can be merged.
  - While offline, changes wait in an outbox and survive a reload. Several tabs share one queue.
- **Optimistic UI that never lies.** Each run's optimistic update is a layer over the confirmed data, and a failed run removes only its own layer. Temporary ids turn into real ids in links and in later requests. This works over Server Component data, a store of its own, or the TanStack Query and SWR caches.
- **Cache refresh you can check.** Tags and paths come from a typed registry that reads use too. A coverage test fails when a read is never refreshed or an invalidation is never read. Other users' screens refresh over `mutaflow/realtime`.
- **Every run, visible and replayable.**
  - Each run writes an event log, which feeds the devtools, OpenTelemetry and Sentry.
  - A race recorded in the browser can be replayed as a test.
  - `fuzzRaces` tries hundreds of orderings, and fault injection works in development.
- **Fits the stack you have.** Adopt it one mutation at a time, next to the action library and the read cache you already use. It is tree-shaken: see [Bundle Size](#bundle-size).
- **Built to be relied on.** 1.0 freezes the stable API under semantic versioning and a written deprecation policy. The wire protocol is versioned. Packages are published from CI with npm provenance.

**When to use it:** an app with many mutations and users who should not lose work, such as dashboards, admin panels, collaborative editors, apps on flaky networks, or buttons that must not charge twice. **When not to:** for a form that posts and reloads the page, a plain Server Action is enough. To cache reads, keep TanStack Query or SWR next to Mutaflow.

## Comparison

### Mutaflow vs `next-safe-action`

The two libraries solve different halves of a mutation, and they work together.

- **`next-safe-action`** builds the server action: input validation, middleware with typed context (auth, rate limits), server error handling, and hooks to call the action from the client.
- **Mutaflow** organizes what happens around the call: the optimistic update, retries and cancellation, which cache tags and paths the mutation invalidates, field errors in forms, and an event log you can inspect in devtools and assert on in tests.

| | `next-safe-action` | Mutaflow |
|---|---|---|
| Input validation on the server | yes, any Standard Schema (`inputSchema`) | yes, with `createMutationAction` or by hand |
| Server middleware and typed context (auth, metadata) | yes (`use`, `metadata`) | typed context (`ctx`, resolved once and passed to `authorize`, `rateLimit`, `idempotency` and the handler); `createActionClient` with `extend` for a chain of contexts shared by the app's actions |
| Output validation | yes (`outputSchema`); a result that does not match is an error | yes (`output`); a result that does not match is not sent, and the change still counts as made |
| Bind args | yes | no |
| Error handling | `serverError`, `validationErrors`, `returnValidationErrors`, `handleServerError` | `actionFailure` / `FlowActionError`: field errors and messages survive production builds; failure codes declared with the mutation, checked in the handler and typed on the client |
| Client hooks | `useAction`, `useOptimisticAction` | `useFlow`, `useOptimisticFlow`, `useFlowForm` |
| Optimistic updates | `useOptimisticAction` with an `updateFn` | `useOptimisticFlow` on server data, or a resource store with rollback and reconcile |
| Forms | through its react-hook-form adapter | `useFlowForm` on `useActionState`: schema parsing in the form, field errors from the client and the server; recipes for react-hook-form and TanStack Form |
| Forms without JavaScript (progressive enhancement) | through React `useActionState` with the safe action | `createFormAction` plus `useFlowForm(flow, { formAction })`: the form posts to the server until the page is hydrated, then runs the flow |
| Retries and cancellation | no | yes, per flow |
| Undo window ("Deleted. Undo") before the call is sent | no | `undo: { delayMs }` |
| A retry does not repeat a mutation that already happened | no | `idempotency` on the server action, per mutation id |
| Concurrent runs of one mutation | no | `concurrency`: queue, drop or keep the latest run, per key |
| Mutation state outside the component that started it | no | `useMutationState(flow, { key })` |
| Cache invalidation | you call `revalidateTag` / `revalidatePath` in the action | declared once in a contract and applied by the server action; the client flow reports what was invalidated |
| One definition for server and client | no | `defineMutation`: name, schema and contract shared by both sides |
| Lifecycle hooks | `onExecute`, `onSuccess`, `onError`, `onSettled` | `beforeRun`, `onSuccess`, `onError`, `onSettled` on the flow; `onSuccess`, `onError`, `onSettled` on the hook and on `run`; plus client middleware and an event log |
| Devtools, OpenTelemetry, Sentry | no | `@mutaflow/devtools`, `mutaflow/otel`, `mutaflow/sentry` |
| One trace from the click to the server handler | no | the flow sends `traceparent`; `continueTrace` on the server action |
| Test helpers | no | `@mutaflow/testkit` |
| Maturity | v8, widely used | 1.0: the stable API is frozen under semver |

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

### Mutaflow vs TanStack Query and SWR

TanStack Query and SWR cache reads, and run a mutation as a request with callbacks around it. Mutaflow is about the mutation itself: an id the server deduplicates, a queue that survives going offline, conflicts, and a cache contract that the server applies. It works alongside them: `mutaflow/query` and `mutaflow/swr` keep Mutaflow's optimistic layers in their caches (see [TanStack Query and SWR](#tanstack-query-and-swr)).

### Mutaflow vs Handwritten Server Action Glue

`useOptimistic` plus `revalidateTag` is fine for one form. Across a whole app, the same questions come back in every component: what happens on a double click, on a lost response, offline, or in a second tab. Mutaflow answers them once, in the flow, and makes every answer visible in devtools and testable.

## Key Surfaces

- `mutaflow`
- `mutaflow/react`
- `mutaflow/next`
- `mutaflow/next/server`
- `mutaflow/next-safe-action`
- `mutaflow/otel`: OpenTelemetry sink for the mutation event log
- `mutaflow/sentry`: Sentry sink for the mutation event log
- `mutaflow/redis`: idempotency store in Redis, for ioredis and node-redis
- `mutaflow/postgres`: the stores and the realtime transport in Postgres, without Redis
- `mutaflow/outbox`: keeps mutations across reloads and lost connections
- `mutaflow/tabs`: shares mutation state between browser tabs
- `mutaflow/saga`: mutations of several steps, with compensations and progress kept per mutation id
- `mutaflow/realtime`: sends the invalidations of mutations to other users' browsers over Server-Sent Events
- `mutaflow/http`: mutations over HTTP, for React Router 7, TanStack Start and other `Request`/`Response` servers
- `mutaflow/query` and `mutaflow/swr`: optimistic layers in the caches of TanStack Query and SWR
- `mutaflow/react-native`: storage and connection state for React Native and Expo

## Ecosystem

- `@mutaflow/devtools`: timeline, inspector, fault injection and time travel
- `@mutaflow/testkit`: test helpers, race fuzzing, and the `mutaflow-contracts` CLI
- `@mutaflow/eslint-plugin`: rules for contracts on server actions, idempotent writes, registry tags and stable flow names
