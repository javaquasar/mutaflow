import { startTransition, useOptimistic } from "react";

import { runFlow } from "../core/runFlow.js";
import type {
  FlowRunInternalOptions,
  FlowDefinition,
  FlowMeta,
  FlowRunResult,
  UseOptimisticFlowOptions,
  UseOptimisticFlowResult,
} from "../types.js";
import { useFlowController, type FlowExecutor } from "./useFlow.js";

// Keeps `state` the only inference source for TState, so a flow with an
// untyped optimistic config still yields a typed `result.state`, while a flow
// over `Todo[]` rejects state of another type. (Local version of TS 5.4 NoInfer.)
type NoInferState<T> = [T][T extends any ? 0 : never];

/**
 * Runs a flow inside one async transition, so React keeps optimistic state until
 * the action and the revalidated server data have settled. Shared with `useFlowForm`.
 */
export function createTransitionExecutor<TInput, TResult, TMeta extends FlowMeta>(
  flow: FlowDefinition<TInput, TResult, TMeta, any>,
  addOptimistic: ((input: TInput) => void) | undefined,
): FlowExecutor<TInput, TResult, TMeta> {
  return (input, runOptions) =>
    new Promise<FlowRunResult<TResult, TMeta>>((resolve, reject) => {
      startTransition(async () => {
        try {
          const options: FlowRunInternalOptions<TMeta> = {
            ...runOptions,
            store: undefined,
            applyOptimistic: addOptimistic
              // Wrapped again because it may run after an `await` (in `beforeRun`),
              // where React no longer knows it belongs to this transition.
              ? (value) => startTransition(() => addOptimistic(value as TInput))
              : undefined,
          };
          resolve(await runFlow(flow, input, options));
        } catch (error) {
          reject(error);
        }
      });
    });
}
/**
 * Runs a flow on top of React's `useOptimistic` instead of a Mutaflow resource store.
 *
 * `state` is the source of truth, typically data passed down from a Server Component.
 * While a run is in flight, `result.state` shows `state` with `flow.config.optimistic.apply`
 * applied for every pending input. When the run's transition ends, React drops the optimistic
 * state and `result.state` follows `state` again:
 *
 * - on success, the Server Action revalidated the page, so `state` already contains the
 *   server's version of the item (use `withFlowContract` so the right tags are revalidated);
 * - on failure or cancellation, `state` is unchanged, so the optimistic item simply disappears.
 *
 * There is no store to hydrate, no `rollback`, and no `reconcile` step.
 * If the action does not revalidate the data `state` comes from, the optimistic item
 * disappears after success as well: refresh the data (e.g. `router.refresh()`) in that case.
 *
 * ```tsx
 * function Todos({ todos }: { todos: Todo[] }) {
 *   const createTodo = useOptimisticFlow(createTodoFlow, todos, { events });
 *   return (
 *     <>
 *       <button onClick={() => createTodo.run({ title: "New" })}>Add</button>
 *       {createTodo.state.map((todo) => <TodoRow key={todo.id} todo={todo} />)}
 *     </>
 *   );
 * }
 * ```
 */
export function useOptimisticFlow<TInput, TResult, TState, TMeta extends FlowMeta = FlowMeta>(
  flow: FlowDefinition<TInput, TResult, TMeta, NoInferState<TState>>,
  state: TState,
  options: UseOptimisticFlowOptions<TMeta> = {},
): UseOptimisticFlowResult<TInput, TResult, TState, TMeta> {
  const apply = flow.config.optimistic?.apply;
  const [optimisticState, addOptimistic] = useOptimistic(
    state,
    (current: TState, input: TInput): TState => (apply ? apply(current, input) : current),
  );

  const mutation = useFlowController(flow, options, {
    optimistic: Boolean(apply),
    execute: createTransitionExecutor(flow, apply ? addOptimistic : undefined),
  });

  return {
    ...mutation,
    state: optimisticState,
  };
}
