import { actionFailure } from "mutaflow";
import { createMutationHandler } from "mutaflow/http";

import { idempotencyStore, insertTodo } from "./data.server";
import { createTodo } from "./todos.mutation";

// Two routes answer with it: api/todos/create for the flow, and the page
// itself for the form while JavaScript has not loaded.
export const handleCreateTodo = createMutationHandler(
  createTodo,
  async ({ title }) => (await insertTodo(title)) ?? actionFailure({ code: "title_taken", fieldErrors: { title: ["This title is taken"] } }),
  { idempotency: { store: idempotencyStore } },
);
