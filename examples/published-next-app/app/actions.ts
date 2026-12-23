"use server";

// `updateTag` (Next.js 16) gives `consistency.immediate` read-your-own-writes
// semantics: the page shows the new todo as soon as the action returns.
import { revalidatePath, revalidateTag, updateTag } from "next/cache";

import { actionFailure } from "mutaflow";
import { createMutationAction } from "mutaflow/next/server";

import { insertTodo, titleExists } from "../lib/data";
import { createTodo, type CreateTodoInput } from "../lib/todos.mutation";

// createMutationAction validates the input with the mutation's schema, because
// a server action is a public endpoint, and refreshes the cache after a success.
//
// Expected failures are returned, not thrown: in production Next.js hides the
// message of a thrown error, so the page could not show it.
export const createTodoAction = createMutationAction(
  createTodo,
  async ({ title, mode }) => {
    await new Promise((resolve) => setTimeout(resolve, mode === "slow" ? 1400 : 250));

    if (mode === "error") {
      return actionFailure<CreateTodoInput>({
        code: "demo_rejected",
        formErrors: ["Server rejected this mutation so you can watch rollback happen."],
      });
    }

    if (await titleExists(title)) {
      return actionFailure<CreateTodoInput>({
        code: "title_taken",
        fieldErrors: { title: [`"${title}" already exists`] },
      });
    }

    const todo = await insertTodo(title);
    return { id: todo.id, title: todo.title };
  },
  { revalidateTag, updateTag, revalidatePath },
);
