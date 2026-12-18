// Type-level tests: failure codes declared with the mutation.
import { actionFailure, conflictFailure, isFlowActionError, type MutaflowFailureCode } from "mutaflow";
import { createMutationHandler } from "mutaflow/http";
import { defineMutation } from "mutaflow/next";
import { createMutationAction } from "mutaflow/next/server";

type CreateTodoInput = { title: string };
type Todo = { id: string; title: string };

const createTodo = defineMutation<CreateTodoInput, Todo, "taken" | "too_many_todos">({ name: "createTodo" });

// The handler may return the declared codes and mutaflow's own.
export const createTodoAction = createMutationAction(
  createTodo,
  async (input) => {
    if (input.title === "Milk") return actionFailure({ code: "taken", fieldErrors: { title: ["Already exists"] } });
    if (input.title === "Many") return actionFailure({ code: "too_many_todos" });
    if (input.title === "Old") return conflictFailure({ expectedVersion: 1, currentVersion: 2 });
    if (input.title === "Saga") return actionFailure({ code: "saga_failed" });
    return { id: "1", title: input.title };
  },
  {},
);

// Not a declared code.
createMutationAction(
  createTodo,
  // @ts-expect-error "typo" is not a code of createTodo
  async () => actionFailure({ code: "typo" }),
  {},
);

// With declared codes, give actionFailure both type arguments or none: with
// only the input, the code is a plain string.
createMutationAction(
  createTodo,
  // @ts-expect-error the code is widened to string
  async () => actionFailure<CreateTodoInput>({ code: "taken" }),
  {},
);
createMutationAction(createTodo, async () => actionFailure<CreateTodoInput, "taken">({ code: "taken" }), {});

// Over HTTP too.
createMutationHandler(createTodo, async () => actionFailure({ code: "taken" }));
// @ts-expect-error "typo" is not a code of createTodo
createMutationHandler(createTodo, async () => actionFailure({ code: "typo" }));

// What the action returns has the declared codes and mutaflow's own.
export async function returned() {
  const result = await createTodoAction({ title: "Milk" });
  if ("kind" in result) {
    const code: "taken" | "too_many_todos" | MutaflowFailureCode | undefined = result.code;
    return code;
  }
  return result.id;
}

// On the client: the mutation types error.code.
export function describe(error: unknown): string {
  if (!isFlowActionError(error, createTodo)) return "unexpected";
  switch (error.code) {
    case "taken":
      return error.fieldErrors.title?.[0] ?? "taken";
    case "too_many_todos":
      return "Delete a todo first";
    case "rate_limited":
      return `Try again in ${error.retryAfterMs ?? 0} ms`;
    case undefined:
      return error.message;
    default: {
      const other: MutaflowFailureCode = error.code;
      return other;
    }
  }
}

export function typo(error: unknown) {
  // @ts-expect-error "typo" can never be the code
  return isFlowActionError(error, createTodo) && error.code === "typo";
}

// Without declared codes, any code goes, as before.
const renameTodo = defineMutation<{ id: string; title: string }, Todo>({ name: "renameTodo" });
createMutationAction(renameTodo, async () => actionFailure<{ id: string; title: string }>({ code: "anything" }), {});
export function plain(error: unknown) {
  if (isFlowActionError(error, renameTodo)) {
    const code: string | undefined = error.code;
    return code;
  }
  if (isFlowActionError(error)) {
    const code: string | undefined = error.code;
    return code;
  }
  return undefined;
}
