// Type-level tests for the Server Action failure protocol.
import {
  actionFailure,
  createFlow,
  defineFlowContract,
  FlowActionError,
  runFlow,
  withActionFailures,
  type ActionFailure,
  type ActionResult,
  type FlowDefinition,
} from "mutaflow";
import { createServerActionAdapter } from "mutaflow/next";
import { withFlowContract } from "mutaflow/next/server";

type CreateTodoInput = { title: string };
type Todo = { id: string; title: string };

async function createTodoAction(input: CreateTodoInput): Promise<Todo | ActionFailure<CreateTodoInput>> {
  if (!input.title) {
    return actionFailure<CreateTodoInput>({ fieldErrors: { title: ["Required"] } });
  }
  return { id: "1", title: input.title };
}

// @ts-expect-error field errors are keyed by input fields
actionFailure<CreateTodoInput>({ fieldErrors: { notAField: ["x"] } });

// @ts-expect-error FlowActionError field errors are keyed by input fields too
new FlowActionError<CreateTodoInput>({ fieldErrors: { notAField: ["x"] } });

const success: ActionResult<Todo | ActionFailure<CreateTodoInput>> = { id: "1", title: "a" };

// The failure is excluded from the flow result, for plain actions and adapters.
const flow = createFlow({
  name: "createTodo",
  action: createServerActionAdapter(createTodoAction),
  redirect: ({ result }) => `/todos/${result.id}`,
});
const flowCheck: FlowDefinition<CreateTodoInput, Todo> = flow;
// @ts-expect-error guards against the result type silently becoming `any`
const flowWrongResult: FlowDefinition<CreateTodoInput, { other: number }> = flow;

const direct = createFlow({
  action: (input: CreateTodoInput) => createTodoAction(input),
  reconcile: {
    target: "todos:list",
    onSuccess: (current, result) => {
      const _id: string = result.id;
      // @ts-expect-error the failure is not part of the result
      void result.fieldErrors;
      return current;
    },
  },
});

async function check() {
  const run = await runFlow(flow, { title: "a" });
  const id: string | undefined = run.data?.id;
  return id;
}

// Server side: a contract over the success type wraps an action that may fail.
const contract = defineFlowContract<CreateTodoInput, Todo>({
  invalidate: ({ result }) => [{ kind: "tag", value: `todos.${result.id}` }],
});
const serverAction = withFlowContract(contract, createTodoAction, { revalidateTag: () => {}, revalidatePath: () => {} });
const serverResult: Promise<Todo | ActionFailure<CreateTodoInput>> = serverAction({ title: "a" });

const wrapped = withActionFailures(async (input: CreateTodoInput) => ({ id: "1", title: input.title }));
const wrappedResult: Promise<Todo | ActionFailure<CreateTodoInput>> = wrapped({ title: "a" });

export { success, flowCheck, flowWrongResult, direct, check, serverResult, wrappedResult };
