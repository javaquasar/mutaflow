// Type-level tests: a form that works before JavaScript has loaded.
import { actionFailure } from "mutaflow";
import { defineMutation } from "mutaflow/next";
import { createFormAction, createMutationAction, type FormAction } from "mutaflow/next/server";
import { useFlowForm } from "mutaflow/react";

type CreateTodoInput = { title: string };
type Todo = { id: string; title: string };

const createTodo = defineMutation<CreateTodoInput, Todo>({ name: "createTodo" });

const createTodoAction = createMutationAction(
  createTodo,
  async (input) =>
    input.title ? { id: "1", title: input.title } : actionFailure<CreateTodoInput>({ fieldErrors: { title: ["Required"] } }),
  {},
);

// Typed from the mutation: the state of a form of CreateTodoInput, with a Todo result.
export const createTodoFormAction: FormAction<CreateTodoInput, Todo> = createFormAction(createTodo, createTodoAction);

export async function stateTypes() {
  const state = await createTodoFormAction({ status: "idle", fieldErrors: {}, formErrors: [], values: {} }, new FormData());
  const title: string[] | undefined = state.fieldErrors.title;
  const typed: string | undefined = state.values.title;
  const result: Todo | undefined = state.result;
  // @ts-expect-error not a field of the form
  void state.fieldErrors.body;
  return { title, typed, result };
}

// The action must take the mutation's input.
// @ts-expect-error the action takes another input
createFormAction(createTodo, async (input: { id: number }) => ({ id: String(input.id), title: "" }));

declare const flow: ReturnType<typeof createTodo.client>;

export function Form() {
  const form = useFlowForm(flow, { formAction: createTodoFormAction, permalink: "/todos" });
  const result: Todo | undefined = form.formState.result;
  const errors: string[] | undefined = form.fieldErrors.title;
  // @ts-expect-error the form action of another mutation
  useFlowForm(flow, {
    formAction: createFormAction(defineMutation<{ id: number }, Todo>({ name: "other" }), async () => ({ id: "1", title: "" })),
  });
  return { action: form.action, result, errors };
}
