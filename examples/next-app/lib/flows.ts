"use client";

import { optimistic } from "mutaflow";

import { createTodoAction, deleteTodoAction, toggleTodoAction } from "../app/actions";
import type { ClientTodo } from "./client-store";
import { createTodo, deleteTodo, toggleTodo, type CreateTodoInput, type DeleteTodoInput, type ToggleTodoInput } from "./todos.mutation";

// The name and the contract come from createTodo, so the flow reports exactly
// the invalidations the server applied.
export const createTodoFlow = createTodo.client(createTodoAction, {
  // Over the server's limit (5 per 10 s), wait as long as it says and send the
  // same run again, with the todo still on screen.
  waitOnRateLimit: true,
  // Used as the useOptimistic reducer. No rollback or reconcile is needed:
  // React drops the optimistic item when the run ends, and the revalidated
  // server data already contains the real todo.
  optimistic: optimistic.insert<CreateTodoInput, ClientTodo>({
    position: "start",
    item: (input) => ({
      id: `temp:${input.title}`,
      title: input.title,
      done: false,
      pending: true,
    }),
  }),
  redirect: ({ result }) => `/todos/${result.id}`,
});

// Next.js sends the Server Actions of a page one at a time, so five quick
// clicks on a checkbox would mean five calls, one after another. With
// "latest", only the call in flight and the newest click reach the server;
// the clicks in between are skipped. Each todo has its own key.
export const toggleTodoFlow = toggleTodo.client(toggleTodoAction, {
  concurrency: { mode: "latest", key: (input) => input.id },
  optimistic: {
    apply: (todos: ClientTodo[], input: ToggleTodoInput) =>
      todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)),
  },
});

// The todo disappears at once, but the server action waits 3 seconds: "Undo"
// cancels the run within that window, the todo comes back, and nothing is sent.
export const DELETE_UNDO_MS = 3_000;

export const deleteTodoFlow = deleteTodo.client(deleteTodoAction, {
  undo: { delayMs: DELETE_UNDO_MS },
  optimistic: {
    apply: (todos: ClientTodo[], input: DeleteTodoInput) => todos.filter((todo) => todo.id !== input.id),
  },
});
