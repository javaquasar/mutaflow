# mutaflow

[![CI](https://github.com/javaquasar/mutaflow/actions/workflows/ci.yml/badge.svg)](https://github.com/javaquasar/mutaflow/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](https://github.com/javaquasar/mutaflow/blob/main/LICENSE)

**Mutations that survive real users.** Optimistic UI, retries, conflicts, offline queues and cache invalidation for React and Next.js, declared once per mutation and tested like code.

Calling a Server Action takes one line. The rest of the work starts when users click twice, lose the connection halfway through a save, edit in two tabs, or change a record a colleague just changed. Mutaflow handles that part. You describe a mutation once, the server action and the client both use that definition, devtools show every run, and tests can replay it.

**[Documentation](https://javaquasar.github.io/mutaflow/)** · [Tutorial: an optimistic form in 10 minutes](https://javaquasar.github.io/mutaflow/guide/tutorial) · [Live demo](https://javaquasar.github.io/mutaflow/demo) · [Try it on CodeSandbox](https://codesandbox.io/p/devbox/github/javaquasar/mutaflow/tree/main/examples/published-next-app)

## Install

```bash
npm install mutaflow
```

Or start from a working Next.js app with an optimistic form, rollback and the devtools panel:

```bash
npx create-next-app@latest my-app -e https://github.com/javaquasar/mutaflow/tree/main/examples/published-next-app
```

It needs React 19, and on the server Node.js 22.12 or later, or an edge runtime. With Next.js, use version 15 or 16.

## Quick Start

A form that adds a todo. The todo shows before the server answers, and disappears again if the server refuses it. `db` is your data layer, and the example uses `zod` for the input; any Standard Schema library works.

**1. Define the mutation once**, in a module that the server and the client share:

```ts
// lib/todos.mutation.ts (no "use client" / "use server")
import { z } from "zod";
import { consistency, defineMutation, tags } from "mutaflow/next";

export type Todo = { id: string; title: string; pending?: boolean };

export const createTodo = defineMutation<{ title: string }, Todo>({
  name: "createTodo",
  input: z.object({ title: z.string().trim().min(1, "Title is required") }),
  consistency: consistency.immediate({ tags: [tags.todos.list()] }),
});
```

**2. The server action** validates the input, runs your code, and then refreshes the tags of the definition:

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

**3. The client flow** adds what the user sees while the server works:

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

**4. The form** shows the list from the server with the new todo on top of it:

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
      {[...(form.fieldErrors.title ?? []), ...form.formErrors].map((message) => (
        <p key={message} role="alert">{message}</p>
      ))}
      <ul>
        {form.state.map((todo) => (
          <li key={todo.id} style={{ opacity: todo.pending ? 0.5 : 1 }}>{todo.title}</li>
        ))}
      </ul>
    </form>
  );
}
```

**5. The page** reads the todos under the tag that the mutation refreshes:

```tsx
// app/page.tsx
import { unstable_cache } from "next/cache";
import { cacheTags, tags } from "mutaflow/next";
import { db } from "@/lib/db";
import { TodoList } from "./todo-list";

const listTodos = unstable_cache(() => db.todos.list(), ["todos"], { tags: cacheTags(tags.todos.list()) });

export default async function Page() {
  return <TodoList todos={await listTodos()} />;
}
```

No form? [`useOptimisticFlow`](https://javaquasar.github.io/mutaflow/features/quick-start) runs a flow from a button. Not on Next.js? See [React Router, TanStack Start and other frameworks](https://javaquasar.github.io/mutaflow/features/http).

## What It Handles

| When | Mutaflow |
|---|---|
| A user clicks twice, or types into an autosaved field | [queues, drops or keeps the latest run](https://javaquasar.github.io/mutaflow/features/concurrency), per record |
| The answer is lost on the way back | [retries with the same mutation id](https://javaquasar.github.io/mutaflow/features/idempotency), and the server applies the change once (Redis or [Postgres](https://javaquasar.github.io/mutaflow/features/postgres)) |
| The connection is gone | keeps the change in an [offline outbox](https://javaquasar.github.io/mutaflow/features/outbox) that survives a reload, and shares it [between tabs](https://javaquasar.github.io/mutaflow/features/tabs) |
| A colleague changed the record first | answers with a [conflict](https://javaquasar.github.io/mutaflow/features/conflicts) that you show or merge |
| One of several changes fails | [removes only its own optimistic update](https://javaquasar.github.io/mutaflow/features/optimistic-layers); [temporary ids](https://javaquasar.github.io/mutaflow/features/temporary-ids) become real ones |
| A user deletes by mistake | holds the change for an [undo window](https://javaquasar.github.io/mutaflow/features/undo) before sending it |
| A call must not be allowed | [checks the user, rate limits and versions](https://javaquasar.github.io/mutaflow/features/server-guards) before your code runs |
| A mutation has several steps | undoes the finished ones when a later one fails ([sagas](https://javaquasar.github.io/mutaflow/features/sagas)) |
| Other users have the page open | [refreshes their screens](https://javaquasar.github.io/mutaflow/features/realtime) too |
| Something went wrong and you need to know what | shows every run in [devtools](https://javaquasar.github.io/mutaflow/packages/devtools), OpenTelemetry and Sentry, and [replays a recorded race in a test](https://javaquasar.github.io/mutaflow/features/record-replay) |

![Mutaflow devtools: the timeline of runs](https://raw.githubusercontent.com/javaquasar/mutaflow/main/docs/assets/devtools-overview.svg)

It works with Server Actions, [next-safe-action](https://javaquasar.github.io/mutaflow/features/comparison), [TanStack Query and SWR](https://javaquasar.github.io/mutaflow/features/query-caches), React Router 7, TanStack Start and [React Native](https://javaquasar.github.io/mutaflow/features/react-native). You can adopt it one mutation at a time, and an app pays only for what it imports ([sizes](https://javaquasar.github.io/mutaflow/features/bundle-size)).

## When to Use It

**Use it** in an app with many mutations and users who should not lose work: dashboards, admin panels, collaborative editors, apps on flaky networks, or buttons that must not charge twice.

**You do not need it** for a form that posts and reloads the page: a plain Server Action is enough. To cache reads, keep TanStack Query or SWR next to Mutaflow. See [how it compares](https://javaquasar.github.io/mutaflow/features/comparison).

## More

- Settings such as `events`, `retries` and the offline outbox are passed once, with [`<MutaflowProvider>`](https://javaquasar.github.io/mutaflow/features/quick-start#settings-for-the-whole-app)
- For AI assistants: [llms.txt](https://javaquasar.github.io/mutaflow/llms.txt), a short guide to the API, and [llms-full.txt](https://javaquasar.github.io/mutaflow/llms-full.txt), all of the documentation in one file
- [All features](https://github.com/javaquasar/mutaflow/blob/main/docs/FEATURES.md) on one page, and the [entry points](https://javaquasar.github.io/mutaflow/features/entry-points)
- [Production checklist](https://javaquasar.github.io/mutaflow/guide/production) and [recipes](https://github.com/javaquasar/mutaflow/tree/main/docs/recipes): file upload, infinite list, one change in several queries, autosave, payment, form libraries
- Example apps: [Next.js](https://github.com/javaquasar/mutaflow/tree/main/examples/published-next-app), [React Router](https://github.com/javaquasar/mutaflow/tree/main/examples/react-router-app), [TanStack Start](https://github.com/javaquasar/mutaflow/tree/main/examples/tanstack-start-app), [TanStack Query, next to `useMutation`](https://github.com/javaquasar/mutaflow/tree/main/examples/tanstack-query-app), [several servers and one Postgres](https://github.com/javaquasar/mutaflow/tree/main/examples/postgres-app)
- Migrating from [`useMutation`](https://javaquasar.github.io/mutaflow/migration/tanstack-query), [next-safe-action](https://javaquasar.github.io/mutaflow/migration/next-safe-action) or [mutaflow 0.8](https://javaquasar.github.io/mutaflow/migration/from-0.8)
- Companion packages: [`@mutaflow/devtools`](https://www.npmjs.com/package/@mutaflow/devtools), [`@mutaflow/testkit`](https://www.npmjs.com/package/@mutaflow/testkit), [`@mutaflow/eslint-plugin`](https://www.npmjs.com/package/@mutaflow/eslint-plugin)

## Status

The stable APIs are frozen under semantic versioning and break only in a major release. Some entry points are still experimental and may change in a minor one: the [stability policy](https://javaquasar.github.io/mutaflow/migration/stability) lists them. The [changelog](https://github.com/javaquasar/mutaflow/blob/main/CHANGELOG.md) has every release.
