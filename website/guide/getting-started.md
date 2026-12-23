# Getting Started

This page builds one complete mutation in a Next.js app: renaming a todo. It covers the shared definition, the server action, the client flow and the component, and then adds what production needs.

To see a finished app before building one, open [the published example on CodeSandbox](https://codesandbox.io/p/devbox/github/javaquasar/mutaflow/tree/main/examples/published-next-app): a Next.js page and Server Action with mutaflow from npm, an optimistic insert, a rollback on a server failure, and the devtools panel. It runs on CodeSandbox, with nothing to install; `npx create-next-app@latest my-app -e https://github.com/javaquasar/mutaflow/tree/main/examples/published-next-app` makes a copy of it on your machine. New to mutaflow? [The tutorial](./tutorial) builds a smaller app one step at a time, with no database.

## Install

```bash
npm install mutaflow
npm install -D @mutaflow/devtools @mutaflow/testkit @mutaflow/eslint-plugin
```

Mutaflow works with React 19 and Next.js 15 or 16. Outside Next.js, the same flows call HTTP endpoints; see [Other Frameworks](/features/http).

## 1. Define the mutation once

A mutation definition is shared by the server and the client, so it lives in a module with neither `"use client"` nor `"use server"`:

```ts
// lib/todos.mutation.ts
import { z } from "zod";
import { consistency, defineMutation, tags } from "mutaflow/next";

export type Todo = { id: string; title: string; version: number };

export type RenameInput = { id: string; title: string; version: number };

export const renameTodo = defineMutation<RenameInput, Todo>({
  name: "renameTodo",
  input: z.object({ id: z.string(), title: z.string().trim().min(1, "Title is required"), version: z.number() }),
  version: { read: (input) => input.version, write: (input, version) => ({ ...input, version: Number(version) }) },
  consistency: ({ result }) => consistency.immediate({ tags: [tags.todos.list(), tags.todos.byId(result.id)] }),
});
```

- `name` identifies the mutation everywhere: in events, devtools, the outbox, recordings and idempotency keys.
- `input` is any Standard Schema (zod, valibot, arktype). The client validates before sending; the server validates again.
- `consistency` is the cache contract: which tags the change invalidates, and whether the user must read their own write right away (`immediate`) or may see stale data briefly (`staleWhileRevalidate`).
- `version` lets the server answer a stale edit with a conflict instead of overwriting someone else's change.

## 2. Write the server action

```ts
// app/actions.ts
"use server";
import { revalidatePath, revalidateTag, updateTag } from "next/cache";
import { createMutationAction } from "mutaflow/next/server";
import { createRedisIdempotencyStore } from "mutaflow/redis";
import { renameTodo } from "@/lib/todos.mutation";

const store = createRedisIdempotencyStore(redis);

export const renameTodoAction = createMutationAction(
  renameTodo,
  async (input) => db.todo.update({ where: { id: input.id }, data: { title: input.title, version: { increment: 1 } } }),
  { revalidateTag, updateTag, revalidatePath },
  {
    idempotency: { store },
    precondition: {
      current: async (input) => {
        const todo = await db.todo.findUnique({ where: { id: input.id } });
        return todo ? { version: todo.version, value: todo } : undefined; // undefined: it was deleted
      },
    },
    authorize: async (input) => (await auth()).userId !== undefined,
  },
);
```

The wrapper validates the input, checks `authorize`, runs the handler at most once per mutation id, answers a stale version with a conflict, and applies the contract after the handler succeeds. Failures come back as values (`actionFailure`), never as thrown errors that Next.js would hide.

## 3. Create the client flow

```ts
// lib/todos.flows.ts
"use client";
import { optimistic } from "mutaflow";
import { renameTodo, type RenameInput, type Todo } from "./todos.mutation";
import { renameTodoAction } from "@/app/actions";

export const renameTodoFlow = renameTodo.client(renameTodoAction, {
  concurrency: { mode: "latest", key: (input) => input.id },
  optimistic: optimistic.update<RenameInput, Todo>({
    match: (todo, input) => todo.id === input.id,
    update: (todo, input) => ({ ...todo, title: input.title }),
  }),
});
```

- `concurrency: "latest"` with a key: a second rename of the same todo cancels the first one in flight; renames of different todos run in parallel.
- The optimistic update shows the new title at once and goes away by itself if the server refuses.

## 4. Use it in a component

```tsx
"use client";
import { useOptimisticFlow } from "mutaflow/react";
import { renameTodoFlow } from "@/lib/todos.flows";

export function TodoList({ todos }: { todos: Todo[] }) {
  // Two more attempts when the network or the server fails; answers such as a conflict are not retried.
  const rename = useOptimisticFlow(renameTodoFlow, todos, { events, retries: 2 });

  return rename.state.map((todo) => (
    <TodoRow
      key={todo.id}
      todo={todo}
      onRename={(title) => rename.run({ id: todo.id, title, version: todo.version })}
    />
  ));
}
```

The data comes from a Server Component. `useOptimisticFlow` layers the optimistic change over it; when the action succeeds, the contract refreshes the tags and the Server Component renders the saved data.

## 5. Add what production needs

Each of these is one option or one object:

| Need | Add |
|---|---|
| See every run | `<MutationDevtoolsPanel store={events} />` from `@mutaflow/devtools` |
| Survive offline and reloads | [`createMutationOutbox`](/features/outbox) and `outbox` on the hook |
| The same state in every tab | [`createTabSync`](/features/tabs) |
| Merge instead of failing on a conflict | [`renameTodo.merge(...)`](/features/conflicts) |
| Other users see the change | [`broadcast: hub.publish`](/features/realtime) |
| Traces | [`createOpenTelemetrySink`](/features/entry-points) and `tracer` on the action |
| Catch mistakes in review | [`@mutaflow/eslint-plugin`](/packages/eslint-plugin) |
| Fail CI on cache gaps | [`mutaflow-contracts`](/packages/testkit#contract-matrix-in-ci) |
| Find races | [`fuzzRaces`](/packages/testkit#fuzzing-races) |

Then read the [Production Checklist](./production).
