import { unstable_cache } from "next/cache";

import { cacheTags, tags } from "mutaflow/next";

export type TodoRecord = {
  id: string;
  title: string;
  createdAt: string;
};

// Replace this with your database. Kept on globalThis so the page and the server action share one in-memory
// list: Next.js may load this module separately for each of them.
const globalStore = globalThis as typeof globalThis & { __mutaflowDemoTodos?: TodoRecord[] };

const todos: TodoRecord[] = (globalStore.__mutaflowDemoTodos ??= [
  {
    id: "todo-vision",
    title: "See optimistic UI appear instantly",
    createdAt: new Date("2026-03-27T09:30:00.000Z").toISOString(),
  },
  {
    id: "todo-devtools",
    title: "Inspect grouped mutation events in the devtools panel",
    createdAt: new Date("2026-03-27T09:45:00.000Z").toISOString(),
  },
]);

// Tagged from the registry the createTodo mutation uses, so the page shows the
// new todo as soon as the server action finishes.
export const listTodos = unstable_cache(async (): Promise<TodoRecord[]> => [...todos], ["todos.list"], {
  tags: cacheTags(tags.todos.list()),
});

export async function insertTodo(title: string): Promise<TodoRecord> {
  const todo = {
    id: `todo-${Date.now()}`,
    title,
    createdAt: new Date().toISOString(),
  } satisfies TodoRecord;

  todos.unshift(todo);
  return todo;
}

export async function titleExists(title: string): Promise<boolean> {
  const normalized = title.trim().toLowerCase();
  return todos.some((todo) => todo.title.trim().toLowerCase() === normalized);
}
