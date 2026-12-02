"use server";

// On Next.js 16+, also pass `updateTag` so `consistency.immediate` gets
// read-your-own-writes semantics. Next.js 15 falls back to `revalidateTag`.
import { revalidatePath, revalidateTag } from "next/cache";

import { withFlowContract } from "mutaflow/next/server";

import { insertTodo } from "../lib/data";
import { createTodoContract, type CreatedTodo, type CreateTodoInput } from "../lib/todo-contract";

// The invalidations come from createTodoContract and are applied after the
// action succeeds. The client flow uses the same contract, so they cannot drift.
export const createTodoAction = withFlowContract(
  createTodoContract,
  async (input: CreateTodoInput): Promise<CreatedTodo> => {
    const title = input.title.trim();

    if (!title) {
      throw new Error("Title is required");
    }

    await new Promise((resolve) => setTimeout(resolve, 400));

    const todo = await insertTodo(title);

    return {
      id: todo.id,
      title: todo.title,
    };
  },
  { revalidateTag, revalidatePath },
  {
    onApplied: (summary) => {
      console.log("[mutaflow] applied", JSON.stringify(summary.invalidations));
    },
  },
);
