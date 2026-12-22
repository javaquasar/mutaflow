import { createFileRoute } from "@tanstack/react-router";

import { handleCreateTodo } from "../../../lib/create-todo.server";

export const Route = createFileRoute("/api/todos/create")({
  server: { handlers: { POST: ({ request }) => handleCreateTodo(request) } },
});
