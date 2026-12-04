"use client";

import { optimistic } from "mutaflow";

import { createTodoAction } from "../app/actions";
import type { ClientTodo } from "./client-store";
import { createTodo, type CreateTodoInput } from "./todos.mutation";

// The name and the contract come from createTodo, so the flow reports exactly
// the invalidations the server applied.
export const createTodoFlow = createTodo.client(createTodoAction, {
  // Used as the useOptimistic reducer. No rollback or reconcile is needed:
  // React drops the optimistic item when the run ends, and the revalidated
  // server data already contains the real todo.
  optimistic: optimistic.insert<CreateTodoInput, ClientTodo>({
    position: "start",
    item: (input) => ({
      id: `temp:${input.title}`,
      title: input.title,
      pending: true,
    }),
  }),
  redirect: ({ result }) => `/todos/${result.id}`,
});
