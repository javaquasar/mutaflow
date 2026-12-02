"use client";

import { createFlow, optimistic } from "mutaflow";
import { createServerActionAdapter } from "mutaflow/next";

import { createTodoAction } from "../app/actions";
import type { ClientTodo } from "./client-store";
import { createTodoContract, type CreateTodoInput } from "./todo-contract";

export const createTodoFlow = createFlow({
  action: createServerActionAdapter(createTodoAction, { name: "createTodoAction" }),
  // The server action applies this contract; the flow reports the same
  // invalidations in its events and devtools.
  ...createTodoContract,
  optimistic: optimistic.insert<CreateTodoInput, ClientTodo>({
    target: "todos:list",
    position: "start",
    item: (input) => ({
      id: `temp:${input.title}`,
      title: input.title,
      pending: true,
    }),
  }),
  reconcile: {
    target: "todos:list",
    onSuccess: (current, result) =>
      (Array.isArray(current) ? (current as ClientTodo[]) : []).map((todo) =>
        String(todo.id).startsWith("temp:") && todo.title === result.title
          ? { ...todo, id: result.id, pending: false }
          : todo,
      ),
  },
  redirect: ({ result }) => `/todos/${result.id}`,
});
