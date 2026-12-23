# Tutorial: an Optimistic Form in 10 Minutes

You will build a todo list in Next.js. A new todo appears the moment you press Add, the server saves it, and if the server refuses, the todo disappears again and the form shows why. No database, Redis or account is needed: the data lives in memory.

[Getting Started](/guide/getting-started) covers more in less space, including versions, idempotency and authorization. This page goes one small step at a time.

## 0. See the result first

Open [the published example on CodeSandbox](https://codesandbox.io/p/devbox/github/javaquasar/mutaflow/tree/main/examples/published-next-app). It runs in your browser, with nothing to install and no account; if CodeSandbox offers two previews, open **Preview: 3000**. It is the same kind of app as this tutorial builds, a todo list with an optimistic insert, plus a scenario switch and the devtools panel. Pick "Server error" and add a todo: it appears, then rolls back, and the message comes from the server.

To have that app on your machine instead, ready to change:

```bash
npx create-next-app@latest my-app -e https://github.com/javaquasar/mutaflow/tree/main/examples/published-next-app
```

The rest of this page builds a smaller one by hand, to show what each file is for.

## 1. Create the app

```bash
npx create-next-app@latest todos --typescript --app --no-tailwind --no-src-dir --import-alias "@/*"
cd todos
npm install mutaflow zod
```

Mutaflow works with React 19 and Next.js 15 or 16. Run `npm run dev` and leave it running; the page reloads as you save files.

## 2. Data that the page reads

In a real app this is your database. Here it is a list in memory, read through a cache tag, so the server action can tell Next.js to read it again:

```ts
// lib/data.ts
import { unstable_cache } from "next/cache";
import { cacheTags, tags } from "mutaflow/next";

export type Todo = { id: string; title: string };

// On globalThis: Next.js may load this module once for the page and once
// for the server action, and both must see one list.
const memory = globalThis as typeof globalThis & { todos?: Todo[] };
const todos = (memory.todos ??= [{ id: "1", title: "Read the tutorial" }]);

export const listTodos = unstable_cache(async () => [...todos], ["todos"], { tags: cacheTags(tags.todos.list()) });

export async function insertTodo(title: string): Promise<Todo> {
  const todo = { id: crypto.randomUUID(), title };
  todos.unshift(todo);
  return todo;
}
```

`tags.todos.list()` is the tag `"todos.list"`. Using the builder on both sides, here and in the mutation below, means a typo cannot split them apart.

## 3. Define the mutation once

The definition is shared by the server and the client, so its module has neither `"use client"` nor `"use server"`:

```ts
// lib/todos.mutation.ts
import { z } from "zod";
import { consistency, defineMutation, tags } from "mutaflow/next";
import type { Todo } from "./data";

export const createTodo = defineMutation<{ title: string }, Todo>({
  name: "createTodo",
  input: z.object({ title: z.string().trim().min(1, "Title is required") }),
  consistency: consistency.immediate({ tags: [tags.todos.list()] }),
});
```

- `name` identifies the mutation in events, devtools and logs.
- `input` validates the form in the browser, and again on the server, because a server action is a public endpoint.
- `consistency` is the cache contract: after a success, the tag `todos.list` is refreshed, and `immediate` means the user sees their own todo right away.

## 4. The server action

```ts
// app/actions.ts
"use server";
import { revalidatePath, revalidateTag, updateTag } from "next/cache";
import { actionFailure } from "mutaflow";
import { createMutationAction } from "mutaflow/next/server";
import { insertTodo } from "@/lib/data";
import { createTodo } from "@/lib/todos.mutation";

export const createTodoAction = createMutationAction(
  createTodo,
  async (input) => {
    // A slow server, so that you can see the todo before the answer comes.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    // So that you can watch a failure: a todo titled "fail" is refused.
    if (input.title.toLowerCase() === "fail") {
      return actionFailure({ formErrors: ["The server refused this todo."] });
    }
    return insertTodo(input.title);
  },
  { revalidateTag, updateTag, revalidatePath },
);
```

`createMutationAction` validates the input with the schema, runs your handler, and on success applies the contract: it calls `updateTag("todos.list")`. A refusal is returned with `actionFailure`, not thrown, because Next.js hides the message of a thrown error in production.

## 5. The client flow

The flow is the client half: it calls the server action and shows the todo before the server answers.

```ts
// lib/flows.ts
"use client";
import { optimistic } from "mutaflow";
import { createTodoAction } from "@/app/actions";
import type { Todo } from "./data";
import { createTodo } from "./todos.mutation";

export type ShownTodo = Todo & { pending?: boolean };

export const createTodoFlow = createTodo.client(createTodoAction, {
  optimistic: optimistic.insert<{ title: string }, ShownTodo>({
    position: "start",
    item: (input) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
  }),
});
```

The optimistic item has a temporary id and `pending: true`. When the run ends it is dropped: on a success, the refreshed list from the server already holds the real todo; on a failure, it is simply gone.

## 6. The form

```tsx
// app/TodoList.tsx
"use client";
import { useFlowForm } from "mutaflow/react";
import { createTodoFlow, type ShownTodo } from "@/lib/flows";

export function TodoList({ todos }: { todos: ShownTodo[] }) {
  const form = useFlowForm(createTodoFlow, { state: todos });

  return (
    <>
      <form action={form.action}>
        <input name="title" defaultValue={form.values.title ?? ""} aria-invalid={Boolean(form.fieldErrors.title)} />
        <button disabled={form.pending}>Add</button>
        {[...(form.fieldErrors.title ?? []), ...form.formErrors].map((message) => (
          <p key={message} role="alert">
            {message}
          </p>
        ))}
      </form>
      <ul>
        {form.state.map((todo) => (
          <li key={todo.id} style={{ opacity: todo.pending ? 0.5 : 1 }}>
            {todo.title}
          </li>
        ))}
      </ul>
    </>
  );
}
```

```tsx
// app/page.tsx
import { listTodos } from "@/lib/data";
import { TodoList } from "./TodoList";

export default async function Page() {
  return (
    <main>
      <h1>Todos</h1>
      <TodoList todos={await listTodos()} />
    </main>
  );
}
```

`form.pending` is true while a submission runs, so the button cannot send the same todo twice. `useFlowForm` takes the server's list as `state` and gives back `form.state`: that list with the optimistic items on top. The prop is typed `ShownTodo[]` so that `todo.pending` type-checks; the page passes plain `Todo[]`, which fits. It also reads the form with the mutation's schema, so `form.fieldErrors` and `form.formErrors` are filled for you, and `form.values` keeps what was typed when a submission fails.

## 7. Try it

Open `http://localhost:3000`.

- **Add a todo.** It shows at once, faded, and after a second it is saved: the fade goes, because the item now comes from the server.
- **Add one titled `fail`.** It shows, faded, and a second later it disappears and the server's message appears. Nothing else in the list moved.
- **Submit an empty title.** "Title is required" appears and no request is sent: the schema ran in the browser.

## Where to go next

- **A flaky network:** pass `retries: 1` to `useFlowForm`. A retry carries the same mutation id, and with [`idempotency`](/features/idempotency) on the server the change is applied once even if the first response was lost.
- **Double clicks on a payment button:** [concurrency](/features/concurrency) modes `drop`, `queue` and `latest`.
- **See every run:** add [`@mutaflow/devtools`](/packages/devtools), as in the CodeSandbox example.
- **Someone else changed the record:** versions and conflicts, in [Getting Started](/guide/getting-started).
- **Before going live:** the [Production Checklist](/guide/production).
