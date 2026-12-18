// Migrating from next-safe-action. Two ways: keep the action and wrap it in a
// flow (step 1, no server change), or move it to createMutationAction for
// idempotent retries, guards and actionFailure (step 2).
import { actionFailure } from "mutaflow";
import { defineMutation } from "mutaflow/next";
import { createMemoryIdempotencyStore, createMutationAction } from "mutaflow/next/server";
import { createNextSafeActionFlow, type NextSafeActionError, type NextSafeActionLike } from "mutaflow/next-safe-action";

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

// Step 2: the same action with createMutationAction. The middleware's ctx
// becomes ctx, its checks become guards (authorize, rateLimit),
// returnValidationErrors becomes actionFailure or a schema on the mutation,
// and retries get the saved answer.
export const renameTodo = defineMutation<RenameInput, Todo>({ name: "renameTodo", invalidate: [{ kind: "tag", value: "todos" }] });

type User = { id: string; canEdit: (todoId: string) => boolean };
const currentUser = async (): Promise<User | null> => ({ id: "u1", canEdit: () => true }); // await auth()
const db = { rename: async (input: RenameInput, _userId: string): Promise<Todo> => ({ id: input.id, title: input.title }) };

export const renameTodoAction = createMutationAction(
  renameTodo,
  (input, _call, { user }) => db.rename(input, user.id),
  { revalidateTag: () => {} },
  {
    idempotency: { store: createMemoryIdempotencyStore(), scope: (_input, { user }) => user.id },
    // was: actionClient.use(authMiddleware), which put the user in ctx
    ctx: async () => {
      const user = await currentUser();
      return user ? { user } : actionFailure({ code: "unauthorized" });
    },
    authorize: (input, _call, { user }) => user.canEdit(input.id),
  },
);

// lib/flows.ts ("use client"): sends the mutation id, so a retry is answered from the store.
export const renameTodoFlow = renameTodo.client(renameTodoAction);
