// Type-level tests for defineMutation.
import { z } from "zod";

import { actionFailure, createFlow, optimistic, type ActionFailure, type FlowDefinition } from "mutaflow";
import { consistency, defineMutation, tags } from "mutaflow/next";
import { createMutationAction } from "mutaflow/next/server";
import { useFlowForm } from "mutaflow/react";

const createTodoInput = z.object({ title: z.string().trim().min(1) });
type CreateTodoInput = z.infer<typeof createTodoInput>;
type Todo = { id: string; title: string };
type ClientTodo = Todo & { pending?: boolean };

const createTodo = defineMutation<CreateTodoInput, Todo>({
  name: "createTodo",
  input: createTodoInput,
  consistency: ({ result }) => consistency.immediate({ tags: [tags.todos.byId(result.id)] }),
});

defineMutation<CreateTodoInput, Todo>({
  name: "createTodo",
  // @ts-expect-error the schema must produce the mutation input
  input: z.object({ count: z.number() }),
});

defineMutation<CreateTodoInput, Todo>({
  name: "createTodo",
  // @ts-expect-error `result` is the mutation result
  invalidate: ({ result }) => [tags.todos.byId(result.missing)],
});

// invalidateOnFailure gets the input and the failure; there is no result.
defineMutation<CreateTodoInput, Todo>({
  name: "createTodo",
  invalidateOnFailure: ({ input, failure }) => [tags.todos.byId(`${input.title}:${failure.code ?? ""}`)],
});

defineMutation<CreateTodoInput, Todo>({
  name: "createTodo",
  // @ts-expect-error a failure has no result
  invalidateOnFailure: ({ result }) => [tags.todos.byId(result.id)],
});

// Server: the handler gets the input and may return a failure keyed by input fields.
const createTodoAction = createMutationAction(
  createTodo,
  async (input) =>
    input.title === "taken" ? actionFailure<CreateTodoInput>({ fieldErrors: { title: ["Taken"] } }) : { id: "1", title: input.title },
  { revalidateTag: () => undefined },
);
const serverResult: Promise<Todo | ActionFailure<CreateTodoInput>> = createTodoAction({ title: "a" });

// @ts-expect-error the handler must return the mutation result
createMutationAction(createTodo, async () => ({ other: 1 }), {});

// Client: the state type comes from the optimistic patch.
const createTodoFlow = createTodo.client(createTodoAction, {
  optimistic: optimistic.insert<CreateTodoInput, ClientTodo>({
    item: (input) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
  }),
});
const flowCheck: FlowDefinition<CreateTodoInput, Todo, any, ClientTodo[]> = createTodoFlow;

// @ts-expect-error the server action must take the mutation input
createTodo.client(async (input: { count: number }) => ({ id: "1", title: String(input.count) }));

// A plain flow has no parse of its own.
const plainFlow = createFlow({ action: createTodoAction });

function TodoForm({ todos }: { todos: ClientTodo[] }) {
  // The mutation flow brings its parse.
  const form = useFlowForm(createTodoFlow, { state: todos });
  useFlowForm(createTodoFlow);
  useFlowForm(plainFlow, { parse: createTodo.parse });
  // @ts-expect-error a plain flow needs a parse option
  useFlowForm(plainFlow, { state: todos });
  const state: ClientTodo[] = form.state;
  const titleError: string[] | undefined = form.fieldErrors.title;
  // @ts-expect-error field errors are keyed by input fields
  void form.fieldErrors.notAField;
  return { state, titleError };
}

export { serverResult, flowCheck, TodoForm };
