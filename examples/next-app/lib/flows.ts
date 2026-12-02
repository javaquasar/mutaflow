"use client";

import { createFlow, optimistic } from "mutaflow";
import { createServerActionAdapter } from "mutaflow/next";

import { createTodoAction } from "../app/actions";
import type { ClientTodo } from "./client-store";
import { createTodoContract, type CreateTodoInput } from "./todo-contract";

export const createTodoFlow = createFlow({
  // A stable name for events, devtools and monitoring. Function names can be
  // minified in production builds.
  name: "createTodoAction",
  action: createServerActionAdapter(createTodoAction),
  // The server action applies this contract; the flow reports the same
  // invalidations in its events and devtools.
  ...createTodoContract,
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
