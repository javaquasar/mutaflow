// The client side of the mutations: how each one looks before the server has
// answered, and how quick runs of it behave.
import { createMutationEventStore, optimistic } from "mutaflow";
import { createHttpAction } from "mutaflow/http";
import { createIndexedDbOutboxStorage, createMemoryOutboxStorage, createMutationOutbox } from "mutaflow/outbox";

import {
  createTodo,
  renameTodo,
  toggleTodo,
  type CreateTodoInput,
  type RenameTodoInput,
  type Todo,
  type ToggleTodoInput,
} from "./todos.mutation";

export type ShownTodo = Todo & { pending?: boolean };

export const events = createMutationEventStore();

export const createTodoFlow = createTodo.client(createHttpAction("/api/todos/create"), {
  optimistic: optimistic.insert<CreateTodoInput, ShownTodo>({
    position: "start",
    item: ({ title }) => ({ id: `temp:${title}`, title, done: false, version: 0, pending: true }),
  }),
});

// Quick clicks on one checkbox send the call in flight and the last click.
export const toggleTodoFlow = toggleTodo.client(createHttpAction("/api/todos/toggle"), {
  concurrency: { mode: "latest", key: (input) => input.id },
  optimistic: {
    apply: (todos: ShownTodo[], input: ToggleTodoInput) =>
      todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)),
  },
});

export const renameTodoFlow = renameTodo.client(createHttpAction("/api/todos/rename"), {
  optimistic: {
    apply: (todos: ShownTodo[], input: RenameTodoInput) =>
      todos.map((todo) => (todo.id === input.id ? { ...todo, title: input.title } : todo)),
  },
});

// A rename made offline waits in IndexedDB, a reload included, and is sent
// when the connection is back. This module also runs on the server, where
// there is no IndexedDB and nothing to send.
export const outbox = createMutationOutbox({
  storage: typeof indexedDB === "undefined" ? createMemoryOutboxStorage() : createIndexedDbOutboxStorage(),
  flows: [renameTodoFlow],
  events,
});

if (typeof window !== "undefined") {
  outbox.start({ intervalMs: 5_000 });
}
