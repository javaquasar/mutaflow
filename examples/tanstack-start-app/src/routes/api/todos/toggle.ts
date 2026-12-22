import { createFileRoute } from "@tanstack/react-router";
import { actionFailure } from "mutaflow";
import { createMutationHandler } from "mutaflow/http";

import { idempotencyStore, updateTodo } from "../../../lib/data.server";
import { toggleTodo } from "../../../lib/todos.mutation";

const handle = createMutationHandler(
  toggleTodo,
  async ({ id, done }) => (await updateTodo(id, { done })) ?? actionFailure({ code: "not_found", message: "This todo no longer exists" }),
  { idempotency: { store: idempotencyStore } },
);

export const Route = createFileRoute("/api/todos/toggle")({
  server: { handlers: { POST: ({ request }) => handle(request) } },
});
