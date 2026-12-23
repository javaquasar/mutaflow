import { startTransition, useLayoutEffect, useMemo, useOptimistic, useRef, useSyncExternalStore } from "react";

import { getFlowName, runFlow } from "../core/runFlow.js";
import type { FlowJournalEntry } from "../types.js";
import type {
  FlowRunInternalOptions,
  FlowDefinition,
  FlowMeta,
  FlowRunCallbacks,
  FlowRunResult,
  UseOptimisticFlowOptions,
  UseOptimisticFlowResult,
} from "../types.js";
import { useFlowController, type FlowExecutor } from "./useFlow.js";

// Keeps `state` the only inference source for TState, so a flow with an
// untyped optimistic config still yields a typed `result.state`, while a flow
// over `Todo[]` rejects state of another type. (Local version of TS 5.4 NoInfer.)
type NoInferState<T> = [T][T extends any ? 0 : never];

type Refresh = () => unknown;

/** Loads the data again. The change is saved by now: an error here must not fail the run. */
async function refreshQuietly(refresh: Refresh, flowName: string) {
  try {
    await refresh();
  } catch (error) {
    console.error(`[mutaflow] ${flowName}: refresh threw`, error);
  }
}

/**
 * Runs a flow inside one async transition, so React keeps optimistic state until
 * the action and the revalidated server data have settled. Shared with `useFlowForm`.
 */
export function createTransitionExecutor<TInput, TResult, TMeta extends FlowMeta>(
  flow: FlowDefinition<TInput, TResult, TMeta, any>,
  addOptimistic: ((input: TInput) => void) | undefined,
  markRunning?: (flowId: string) => void,
  refresh?: Refresh,
): FlowExecutor<TInput, TResult, TMeta> {
  return (input, runOptions) =>
    new Promise<FlowRunResult<TResult, TMeta>>((resolve, reject) => {
      startTransition(async () => {
        if (markRunning && runOptions.flowId) {
          markRunning(runOptions.flowId);
        }
        try {
          const options: FlowRunInternalOptions<TMeta> = {
            ...runOptions,
            store: undefined,
            applyOptimistic: addOptimistic
              ? // Wrapped again because it may run after an `await` (in `beforeRun`),
                // where React no longer knows it belongs to this transition.
                (value) => startTransition(() => addOptimistic(value as TInput))
              : undefined,
          };
          const result = await runFlow(flow, input, options);

          // `invalid_output`: saved as well, only its result could not be sent.
          if (refresh && (result.status === "success" || (result.error as { code?: unknown } | undefined)?.code === "invalid_output")) {
            // Within the transition: the update and the new data change places in one render.
            await refreshQuietly(refresh, getFlowName(flow));
          }

          resolve(result);
        } catch (error) {
          reject(error);
        }
      });
    });
}
type OutboxSource = {
  getSnapshot(): readonly FlowJournalEntry[];
  subscribe(listener: () => void): () => void;
};

const noEntries: readonly FlowJournalEntry[] = [];
const noRuns: ReadonlySet<string> = new Set();
const subscribeNothing = () => () => {};
const getNoEntries = () => noEntries;

function isOutboxSource(outbox: unknown): outbox is OutboxSource {
  return (
    typeof (outbox as Partial<OutboxSource> | undefined)?.getSnapshot === "function" &&
    typeof (outbox as OutboxSource).subscribe === "function"
  );
}

/**
 * React's `useOptimistic` over `state`, plus the runs of `flow` waiting in
 * `outbox`: a change queued offline stays on screen until it is sent, after a
 * reload too. A run started here is shown by `useOptimistic` while its
 * transition lasts, so its own entry is left out until then.
 * Shared with `useFlowForm`.
 */
export function useOptimisticWithOutbox<TInput, TResult, TState, TMeta extends FlowMeta>(
  flow: FlowDefinition<TInput, TResult, TMeta, any>,
  state: TState,
  outbox: unknown,
  enabled: boolean,
  refresh?: Refresh,
): [TState, FlowExecutor<TInput, TResult, TMeta>] {
  const apply = flow.config.optimistic?.apply as ((current: TState, input: TInput) => TState) | undefined;
  const source = enabled && apply && isOutboxSource(outbox) ? outbox : undefined;
  const entries = useSyncExternalStore(source?.subscribe ?? subscribeNothing, source?.getSnapshot ?? getNoEntries, getNoEntries);
  // Ends with the transition of each run, in the same render that drops its optimistic update.
  const [running, markRunning] = useOptimistic(noRuns, (current: ReadonlySet<string>, flowId: string) => new Set(current).add(flowId));
  const flowName = getFlowName(flow);

  const base = useMemo(() => {
    if (!apply) {
      return state;
    }

    let current = state;

    for (const entry of entries) {
      if (entry.flowName !== flowName || running.has(entry.flowId)) {
        continue;
      }

      try {
        current = apply(current, entry.input as TInput);
      } catch (error) {
        console.error(`[mutaflow] could not show the queued change of ${flowName}`, error);
      }
    }

    return current;
  }, [apply, state, entries, flowName, running]);

  const [optimisticState, addOptimistic] = useOptimistic(base, (current: TState, input: TInput): TState =>
    apply ? apply(current, input) : current,
  );

  // An entry that left the outbox without a run of this hook was sent by the
  // outbox: keep its update until the new data is here, as for a run.
  const shownEntries = useRef(entries);

  useLayoutEffect(() => {
    const previous = shownEntries.current;
    shownEntries.current = entries;

    if (!refresh || previous === entries) {
      return;
    }

    const waiting = new Set(entries.map((entry) => entry.mutationId));
    const sent = previous.filter((entry) => entry.flowName === flowName && !waiting.has(entry.mutationId) && !running.has(entry.flowId));

    if (sent.length > 0) {
      startTransition(async () => {
        for (const entry of sent) {
          addOptimistic(entry.input as TInput);
        }
        await refreshQuietly(refresh, flowName);
      });
    }
  }, [entries, refresh, flowName, running, addOptimistic]);

  const execute = createTransitionExecutor(flow, enabled && apply ? addOptimistic : undefined, source ? markRunning : undefined, refresh);
  return [optimisticState, execute];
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
 * With `outbox`, a run that is queued (offline) keeps its update on screen
 * until the outbox sends it, after a reload too: `result.state` applies the
 * outbox entries of this flow over `state`. When the entry is sent, the
 * revalidated `state` has the change.
 *
 * There is no store to hydrate, no `rollback`, and no `reconcile` step.
 * If the action does not revalidate the data `state` comes from (an action over HTTP,
 * a client-side loader), the optimistic item disappears after success as well. Pass
 * `refresh` in that case, e.g. `refresh: revalidate` from React Router's `useRevalidator()`:
 * the update stays until the promise it returns resolves.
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
  options: UseOptimisticFlowOptions<TMeta> & FlowRunCallbacks<TInput, TResult, TMeta> = {},
): UseOptimisticFlowResult<TInput, TResult, TState, TMeta> {
  const apply = flow.config.optimistic?.apply;
  const [optimisticState, execute] = useOptimisticWithOutbox(flow, state, options.outbox, true, options.refresh);

  const mutation = useFlowController(flow, options, {
    optimistic: Boolean(apply),
    execute,
  });

  return {
    ...mutation,
    state: optimisticState,
  };
}
