"use server";

// `updateTag` (Next.js 16) gives `consistency.immediate` read-your-own-writes
// semantics. Without it, on Next.js 15, tags are expired with `revalidateTag`.
import { revalidatePath, revalidateTag, updateTag } from "next/cache";

import { actionFailure } from "mutaflow";
import { createMutationAction } from "mutaflow/next/server";

import { insertTodo, setTodoDone, titleExists } from "../lib/data";
import { createTodo, toggleTodo, type CreatedTodo, type CreateTodoInput } from "../lib/todos.mutation";

// createMutationAction validates the input with the shared schema (an empty
// title comes back as a field error without running the handler), then applies
// the contract after the handler succeeds.
//
// Expected failures are returned, not thrown: in production Next.js replaces
// the message of a thrown error, so the form could not show it. Nothing is
// invalidated for a failure.
export const createTodoAction = createMutationAction(
  createTodo,
  async (input) => {
    if (await titleExists(input.title)) {
      return actionFailure<CreateTodoInput>({
        code: "conflict",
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

// Runs one at a time per todo: the client flow queues the calls (see lib/flows.ts).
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
