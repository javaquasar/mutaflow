// Migrating from next-safe-action. Two ways: keep the action and wrap it in a
// flow (step 1, no server change), or move it to createMutationAction for
// idempotent retries, guards and actionFailure (step 2).
import { defineMutation } from "mutaflow/next";
import { createMemoryIdempotencyStore, createMutationAction } from "mutaflow/next/server";
import { createNextSafeActionFlow, type NextSafeActionError } from "mutaflow/next-safe-action";
import type { NextSafeActionLike } from "mutaflow";

type RenameInput = { id: string; title: string };
type Todo = { id: string; title: string };

// Step 1: the next-safe-action action stays as it is.
//   export const renameTodoAction = actionClient.inputSchema(schema).action(async ({ parsedInput }) => db.rename(parsedInput));
export function wrapSafeAction(renameTodoAction: NextSafeActionLike<RenameInput, Todo>) {
  return createNextSafeActionFlow({
    name: "renameTodo",
    action: renameTodoAction,
    // serverError and validationErrors become a NextSafeActionError; useFlowForm maps validationErrors to fields.
    optimistic: {
      target: "todos",
      apply: (todos: Todo[], input: RenameInput) => todos.map((todo) => (todo.id === input.id ? { ...todo, title: input.title } : todo)),
    },
  });
}
export type RenameError = NextSafeActionError;

// Step 2: the same action with createMutationAction. Middleware becomes guards
// (authorize, rateLimit), returnValidationErrors becomes actionFailure or a
// schema on the mutation, and retries get the saved answer.
export const renameTodo = defineMutation<RenameInput, Todo>({ name: "renameTodo", invalidate: [{ kind: "tag", value: "todos" }] });

export const renameTodoAction = createMutationAction(
  renameTodo,
  async (input) => ({ id: input.id, title: input.title }), // db.rename(input)
  { revalidateTag: () => {} },
  {
    idempotency: { store: createMemoryIdempotencyStore() },
    authorize: async () => true, // was: actionClient.use(authMiddleware)
  },
);

// lib/flows.ts ("use client"): sends the mutation id, so a retry is answered from the store.
export const renameTodoFlow = renameTodo.client(renameTodoAction);
