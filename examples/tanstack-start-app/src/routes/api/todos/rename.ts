import { createFileRoute } from "@tanstack/react-router";
import { actionFailure } from "mutaflow";
import { createMutationHandler } from "mutaflow/http";

import { findTodo, idempotencyStore, updateTodo } from "../../../lib/data.server";
import { renameTodo } from "../../../lib/todos.mutation";

const handle = createMutationHandler(
  renameTodo,
  async ({ id, title }) => (await updateTodo(id, { title })) ?? actionFailure({ code: "not_found", message: "This todo no longer exists" }),
  {
    idempotency: { store: idempotencyStore },
    precondition: {
      current: async ({ id }) => {
        const todo = await findTodo(id);
        return todo ? { version: todo.version, value: todo } : undefined;
      },
    },
  },
);

export const Route = createFileRoute("/api/todos/rename")({
  server: { handlers: { POST: ({ request }) => handle(request) } },
});
