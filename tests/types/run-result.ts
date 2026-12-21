// Type-level tests for FlowRunResult: `status` narrows `data`.
import { createFlow, runFlow, type FlowRunResult, type UseFlowResult } from "mutaflow";

type Todo = { id: string; title: string };

const flow = createFlow({
  name: "createTodo",
  action: async (input: { title: string }): Promise<Todo> => ({ id: "1", ...input }),
});

export async function narrowsOnStatus() {
  const result = await runFlow(flow, { title: "Milk" });

  if (result.status === "success") {
    // No `!` and no `?.`: a successful run has its data.
    const todo: Todo = result.data;
    return todo.id;
  }

  // @ts-expect-error a failed or cancelled run may have no data
  const missing: Todo = result.data;
  // Still readable: kept when a step after the action failed.
  const kept: Todo | undefined = result.data;
  return [missing, kept];
}

export async function fromAHook(save: UseFlowResult<{ title: string }, Todo>) {
  const result = await save.run({ title: "Milk" });
  if (result.status !== "success") return undefined;
  const todo: Todo = result.data;
  return todo;
}

// Code that reads a result without checking `status` keeps compiling.
export function readsWithoutNarrowing(result: FlowRunResult<Todo>) {
  const data: Todo | undefined = result.data;
  const failed: boolean = result.status === "error" || result.cancelled;
  return [data, failed, result.attempts, result.meta];
}

// @ts-expect-error a success needs its data
export const noData: FlowRunResult<Todo> = { flowId: "f", status: "success", attempts: 1, cancelled: false, rolledBack: false, meta: {} };

// 1.1: every result carries the mutation id the server got.
export function readsTheMutationId(result: FlowRunResult<Todo>) {
  const id: string = result.mutationId;
  return id;
}
