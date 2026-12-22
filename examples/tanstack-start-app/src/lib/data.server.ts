// The "database": in memory, for the life of the server.
import { createMemoryIdempotencyStore } from "mutaflow/next/server";

import type { Todo } from "./todos.mutation";

const todos: Todo[] = [{ id: "todo-1", title: "Read the mutaflow docs", done: false, version: 1 }];

/** One store for every route: a retry with the same mutation id is answered from it. */
export const idempotencyStore = createMemoryIdempotencyStore();

// Slow on purpose, so the optimistic update is visible.
const slow = () => new Promise((resolve) => setTimeout(resolve, 400));

export async function listTodos(): Promise<Todo[]> {
  await slow();
  return todos.map((todo) => ({ ...todo }));
}

export async function insertTodo(title: string): Promise<Todo | null> {
  await slow();

  if (todos.some((todo) => todo.title.toLowerCase() === title.toLowerCase())) {
    return null;
  }

  const todo: Todo = { id: crypto.randomUUID(), title, done: false, version: 1 };
  todos.unshift(todo);
  return { ...todo };
}

export async function updateTodo(id: string, change: Partial<Pick<Todo, "title" | "done">>): Promise<Todo | null> {
  await slow();
  const todo = todos.find((item) => item.id === id);
  return todo ? { ...Object.assign(todo, change, { version: todo.version + 1 }) } : null;
}

export async function findTodo(id: string): Promise<Todo | null> {
  return todos.find((todo) => todo.id === id) ?? null;
}
