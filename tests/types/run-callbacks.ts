// Type-level tests for the run callbacks of the hooks.
import { createFlow, type FlowRunCallbacks } from "mutaflow";
import { useFlow, useFlowForm, useOptimisticFlow } from "mutaflow/react";

type Todo = { id: string; title: string };

const flow = createFlow({
  name: "createTodo",
  action: async (input: { title: string }): Promise<Todo> => ({ id: "1", ...input }),
  optimistic: { apply: (todos: Todo[], input: { title: string }) => [...todos, { id: "temp", ...input }] },
});

export function Hooks({ todos }: { todos: Todo[] }) {
  const save = useFlow(flow, {
    onSuccess: (data, input, result) => {
      const id: string = data.id;
      const title: string = input.title;
      const same: Todo = result.data;
      return [id, title, same];
    },
    onError: (_error, _input, result) => {
      const queued: boolean | undefined = result.queued;
      // @ts-expect-error a failed run has no `"success"` status
      const success: "success" = result.status;
      return [queued, success];
    },
    onSettled: (result) => result.status,
  });

  void save.run(
    { title: "Milk" },
    {
      retries: 1,
      onSuccess: (data) => data.title,
      // @ts-expect-error the input of the flow
      onSettled: (_result, input: { name: string }) => input,
    },
  );

  useOptimisticFlow(flow, todos, { onSuccess: (data) => data.id });
  useFlowForm(flow, { parse: () => ({ title: "x" }), state: todos, onError: (error) => error });

  // @ts-expect-error data is the flow's result
  useFlow(flow, { onSuccess: (data: { other: number }) => data });

  return null;
}

export const callbacks: FlowRunCallbacks<{ title: string }, Todo> = { onSuccess: (data) => data.id };
