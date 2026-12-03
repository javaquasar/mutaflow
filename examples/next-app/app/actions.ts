"use server";

// `updateTag` (Next.js 16) gives `consistency.immediate` read-your-own-writes
// semantics. Without it, on Next.js 15, tags are expired with `revalidateTag`.
import { revalidatePath, revalidateTag, updateTag } from "next/cache";

import { actionFailure, FlowActionError } from "mutaflow";
import { withFlowContract } from "mutaflow/next/server";

import { insertTodo, titleExists } from "../lib/data";
import { createTodoContract, type CreatedTodo, type CreateTodoInput } from "../lib/todo-contract";

// The invalidations come from createTodoContract and are applied after the
// action succeeds. The client flow uses the same contract, so they cannot drift.
//
// Expected failures are returned, not thrown: in production Next.js replaces
// the message of a thrown error, so the form could not show it. Nothing is
// invalidated for a failure.
export const createTodoAction = withFlowContract(
  createTodoContract,
  async (input: CreateTodoInput) => {
    const title = input.title.trim();

    if (!title) {
      // Thrown FlowActionError works too: withFlowContract returns it as a failure.
      throw new FlowActionError<CreateTodoInput>({ fieldErrors: { title: ["Title is required"] } });
    }

    if (await titleExists(title)) {
      return actionFailure<CreateTodoInput>({
        code: "conflict",
        fieldErrors: { title: [`"${title}" already exists`] },
      });
    }

    await new Promise((resolve) => setTimeout(resolve, 400));

    const todo = await insertTodo(title);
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
