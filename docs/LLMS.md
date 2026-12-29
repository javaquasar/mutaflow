# Mutaflow

> Mutaflow runs mutations in React 19 and Next.js 15 and 16 apps: optimistic UI, retries that apply once, concurrent clicks, an offline outbox, conflicts, undo and cache invalidation. A mutation is declared once and used by the server action, the client flow and the tests. It does not fetch or cache data: that stays with Server Components, TanStack Query, SWR or the loaders of a router.

Install: `npm install mutaflow`. TypeScript types are included. Mutaflow is ESM only.

## Which API to use

- Next.js, data from a Server Component: `defineMutation` (`mutaflow/next`), `createMutationAction` (`mutaflow/next/server`), and in the component `useFlowForm` for a `<form>` or `useOptimisticFlow` for a button.
- React Router 7, TanStack Start or another server with `Request` and `Response`: the same `defineMutation`, with `createMutationHandler` and `createHttpAction` (`mutaflow/http`). The hooks need `refresh`, which loads the data of the page again.
- Data in TanStack Query or SWR: `createQueryCacheStore` (`mutaflow/query`) or `createSwrStore` (`mutaflow/swr`) as the `store` of `useFlow`.
- Any other action: `createFlow({ name, action })`, with `useFlow` in a component or `runFlow` outside React.

## The usual setup in Next.js

```ts
// lib/todos.mutation.ts, imported by the server and the client
import { consistency, defineMutation, tags } from "mutaflow/next";
import { z } from "zod";

export type Todo = { id: string; title: string; pending?: boolean };

export const createTodo = defineMutation({
  name: "createTodo",
  input: z.object({ title: z.string().trim().min(1, "Title is required") }),
  consistency: consistency.immediate({ tags: [tags.todos.list()] }),
});
```

```ts
// app/actions.ts
"use server";
import { revalidatePath, revalidateTag, updateTag } from "next/cache";
import { createMutationAction } from "mutaflow/next/server";
import { db } from "@/lib/db";
import { createTodo } from "@/lib/todos.mutation";

export const createTodoAction = createMutationAction(
  createTodo,
  async (input) => db.todos.insert(input),
  { revalidateTag, updateTag, revalidatePath }, // Next.js 15 has no updateTag: leave it out
);
```

```ts
// lib/flows.ts
"use client";
import { optimistic } from "mutaflow";
import { createTodoAction } from "@/app/actions";
import { createTodo, type Todo } from "./todos.mutation";

export const createTodoFlow = createTodo.client(createTodoAction, {
  optimistic: optimistic.insert<{ title: string }, Todo>({
    item: (input) => ({ id: "temp", title: input.title, pending: true }),
  }),
});
```

```tsx
// app/todo-list.tsx
"use client";
import { useFlowForm } from "mutaflow/react";
import { createTodoFlow } from "@/lib/flows";
import type { Todo } from "@/lib/todos.mutation";

export function TodoList({ todos }: { todos: Todo[] }) {
  const form = useFlowForm(createTodoFlow, { state: todos });

  return (
    <form action={form.action}>
      <input name="title" defaultValue={form.values.title ?? ""} />
      <button disabled={form.pending}>Add</button>
      {form.fieldErrors.title?.map((message) => <p key={message}>{message}</p>)}
      <ul>{form.state.map((todo) => <li key={todo.id}>{todo.title}</li>)}</ul>
    </form>
  );
}
```

The page reads the todos under the same tag: `unstable_cache(load, ["todos"], { tags: cacheTags(tags.todos.list()) })`, or `cacheTag(...cacheTags(tags.todos.list()))` in a `"use cache"` function.

## Settings for the whole app

`<MutaflowProvider>` (since 1.9) gives every hook below it the `store`, `events`, `outbox`, `retries` and `refresh`. It takes objects a Server Component cannot pass, so in Next.js it goes in a client component that the root layout renders:

```tsx
// app/providers.tsx
"use client";
import { MutaflowProvider } from "mutaflow/react";
import { events, outbox, store } from "@/lib/client";

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <MutaflowProvider store={store} events={events} outbox={outbox}>
      {children}
    </MutaflowProvider>
  );
}
```

## Rules

- Create flows, stores and outboxes at the top level of a module, not inside a component.
- Give each flow a unique `name`: the outbox, `useMutationState` and the devtools find it by name.
- `run()` does not reject when the action fails. Read `result.status` (`"success"`, `"error"`, `"cancelled"`) or use `onSuccess` and `onError`. With `result.queued` the change waits in the outbox.
- Show the `state` that `useOptimisticFlow` or `useFlowForm` returns, not the data you passed in.
- Do not write `rollback`: the optimistic update of a failed run is removed on its own, and the updates of other runs stay.
- `apply` must return a new value and not change the current one. It may run several times.
- Do not call `router.refresh()` after a mutation whose tags are in its `consistency`: the action refreshes them.
- For an answer the user should see, return `actionFailure({ message, fieldErrors })` from the server. With `retries`, a thrown error is retried, and its message does not reach the client.
- Set `retries` or use an outbox only when a repeated call is safe. For inserts and payments, pass `idempotency` to `createMutationAction`: the repeated call then gets the saved result.
- Several clicks on one item: `concurrency: { mode: "latest", key: (input) => input.id }`. A payment button: `mode: "drop"`.
- One change in several lists: `optimistic.also`, or `queriesTarget` with TanStack Query.
