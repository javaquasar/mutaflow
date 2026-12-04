"use server";

// `updateTag` (Next.js 16) gives `consistency.immediate` read-your-own-writes
// semantics: the page shows the new todo as soon as the action returns.
import { revalidatePath, revalidateTag, updateTag } from "next/cache";

import { actionFailure, FlowActionError } from "mutaflow";
import { withFlowContract } from "mutaflow/next/server";

import { insertTodo, titleExists } from "../lib/data";
import { createTodoContract, type CreatedTodo, type CreateTodoInput } from "../lib/todo-contract";

// withFlowContract applies createTodoContract after the action succeeds. The
// client flow spreads the same contract, so devtools show exactly what the
// server invalidated.
//
// Expected failures are returned, not thrown: in production Next.js hides the
// message of a thrown error, so the page could not show it. Nothing is
// invalidated for a failure.
export const createTodoAction = withFlowContract(
  createTodoContract,
  async (input: CreateTodoInput) => {
    const title = input.title.trim();

    if (!title) {
      // A thrown FlowActionError works too: withFlowContract returns it as a failure.
      throw new FlowActionError<CreateTodoInput>({ fieldErrors: { title: ["Title is required"] } });
    }

    await new Promise((resolve) => setTimeout(resolve, input.mode === "slow" ? 1400 : 250));

    if (input.mode === "error") {
      return actionFailure<CreateTodoInput>({
        code: "demo_rejected",
        formErrors: ["Server rejected this mutation so you can watch rollback happen."],
      });
    }

    if (await titleExists(title)) {
      return actionFailure<CreateTodoInput>({
        code: "conflict",
        fieldErrors: { title: [`"${title}" already exists`] },
      });
    }

    const todo = await insertTodo(title);
    const created: CreatedTodo = { id: todo.id, title: todo.title, mode: input.mode };

    return created;
  },
  { revalidateTag, updateTag, revalidatePath },
);
