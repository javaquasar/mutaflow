// Type-level tests for useFlowForm and formParser.
import { z } from "zod";
import { createFlow, defineResource, formParser, optimistic, FlowFormValidationError } from "mutaflow";
import { useFlowForm } from "mutaflow/react";

type Todo = { id: string; title: string; pending?: boolean };
type User = { name: string };
type CreateTodoInput = { title: string };

const createTodo = async (input: CreateTodoInput) => ({ id: "1", title: input.title });

const todoFlow = createFlow({
  action: createTodo,
  optimistic: optimistic.insert({
    target: defineResource<Todo[]>("todos:list"),
    item: (input: CreateTodoInput) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
  }),
});

const todoSchema = z.object({ title: z.string().trim().min(1) });

// The schema output must match the flow input.
const parseTodo: (formData: FormData) => Promise<CreateTodoInput> = formParser(todoSchema);

function Forms(serverTodos: Todo[], serverUsers: User[]) {
  const form = useFlowForm(todoFlow, { parse: formParser(todoSchema), state: serverTodos });
  const state: Todo[] = form.state;
  const titleErrors: string[] | undefined = form.fieldErrors.title;
  const titleValue: string | undefined = form.values.title;
  const resultId: string | undefined = form.formState.result?.id;
  const action: (formData: FormData) => void = form.action;

  // @ts-expect-error field errors are keyed by input fields
  void form.fieldErrors.notAField;

  // @ts-expect-error values are keyed by input fields
  void form.values.notAField;

  // @ts-expect-error the optimistic state must match the flow
  useFlowForm(todoFlow, { parse: parseTodo, state: serverUsers });

  useFlowForm(todoFlow, {
    // @ts-expect-error parse must produce the flow input
    parse: formParser(z.object({ name: z.string() })),
  });

  // Plain parse functions work too, and state is optional.
  const plain = useFlowForm(todoFlow, {
    parse: (formData) => {
      const title = String(formData.get("title") ?? "");
      if (!title) {
        throw new FlowFormValidationError({ fieldErrors: { title: ["Required"] } });
      }
      return { title };
    },
  });

  return { state, titleErrors, titleValue, resultId, action, plain };
}

export { Forms };
