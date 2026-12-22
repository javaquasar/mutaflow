import { actionFailure } from "mutaflow";
import { createMutationHandler } from "mutaflow/http";

import { idempotencyStore, updateTodo } from "../lib/data.server";
import { toggleTodo } from "../lib/todos.mutation";
import type { Route } from "./+types/api.todos.toggle";

const handle = createMutationHandler(
  toggleTodo,
  async ({ id, done }) => (await updateTodo(id, { done })) ?? actionFailure({ code: "not_found", message: "This todo no longer exists" }),
  { idempotency: { store: idempotencyStore } },
);

export const action = (args: Route.ActionArgs) => handle(args);
