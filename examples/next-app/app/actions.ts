"use server";

// `updateTag` (Next.js 16) gives `consistency.immediate` read-your-own-writes
// semantics. Without it, on Next.js 15, tags are expired with `revalidateTag`.
import { revalidatePath, revalidateTag, updateTag } from "next/cache";

import { actionFailure } from "mutaflow";
import { createFormAction, createMutationAction } from "mutaflow/next/server";

import { deleteTodo as removeTodo, insertTodo, setTodoDone, titleExists } from "../lib/data";
import { idempotencyStore } from "../lib/idempotency";
import { createTodo, deleteTodo, toggleTodo, type CreatedTodo, type CreateTodoInput } from "../lib/todos.mutation";

// createMutationAction validates the input with the shared schema (an empty
// title comes back as a field error without running the handler), then applies
// the contract after the handler succeeds.
//
// Expected failures are returned, not thrown: in production Next.js replaces
// the message of a thrown error, so the form could not show it. Nothing is
// invalidated for a failure.
//
// The form retries once (`retries: 1`). If the response of the first call is
// lost after the todo was inserted, the retry carries the same mutation id and
// gets the stored result: no second todo, and no "already exists" error.
export const createTodoAction = createMutationAction(
  createTodo,
  async (input) => {
    if (await titleExists(input.title)) {
      return actionFailure<CreateTodoInput, "title_taken">({
        code: "title_taken",
        fieldErrors: { title: [`"${input.title}" already exists`] },
      });
    }

    await new Promise((resolve) => setTimeout(resolve, 400));

    const todo = await insertTodo(input.title);
    const created: CreatedTodo = { id: todo.id, title: todo.title };

    return created;
  },
  { revalidateTag, updateTag, revalidatePath },
  {
    idempotency: { store: idempotencyStore },
    onApplied: (summary) => {
      console.log(
        "[mutaflow] applied",
        JSON.stringify({
          updatedTags: summary.updatedTags,
          revalidatedTags: summary.revalidatedTags,
          revalidatedPaths: summary.revalidatedPaths,
        }),
      );
    },
  },
);

// The same mutation for the form before JavaScript has loaded: it posts here,
// and the page comes back with the new todo or the field errors. Validation,
// the duplicate check and the invalidations are those of createTodoAction.
export const createTodoFormAction = createFormAction(createTodo, createTodoAction);

// Called for the first and the newest click per todo: the client flow skips the
// clicks in between (concurrency "latest", see lib/flows.ts).
export const toggleTodoAction = createMutationAction(
  toggleTodo,
  async (input) => {
    const todo = await setTodoDone(input.id, input.done);

    if (!todo) {
      return actionFailure({ code: "not_found", formErrors: ["This todo no longer exists"] });
    }

    return { id: todo.id, done: todo.done };
  },
  { revalidateTag, updateTag, revalidatePath },
);

// Called only after the undo window of the client flow has passed (see
// lib/flows.ts): an undone delete never reaches the server.
export const deleteTodoAction = createMutationAction(
  deleteTodo,
  async (input) => {
    if (!(await removeTodo(input.id))) {
      return actionFailure({ code: "not_found", formErrors: ["This todo no longer exists"] });
    }

    return { id: input.id };
  },
  { revalidateTag, updateTag, revalidatePath },
);
