import { useEffect, useMemo, useState } from "react";

import { getMutationState, type MutationState, type MutationStateFilter } from "../core/mutationState.js";
import type { FlowDefinition, FlowMeta, MutationEventStore } from "../types.js";
import { required, useSettings } from "./MutaflowProvider.js";
import { useEvents } from "./useMutationEvents.js";

export type UseMutationStateOptions<TInput> = MutationStateFilter<TInput> & {
  /** The event store the flow reports to, the same one passed to `useFlow` or `useOptimisticFlow`. Default: the one of the `MutaflowProvider`. */
  events?: MutationEventStore;
};

/**
 * Reads whether a flow, or one key of it, has runs in flight and how its last
 * run ended, from anywhere in the tree: a spinner on a list row, a "Saving…"
 * badge in the header. For just the stage of the latest run, `useFlowState`
 * is lighter.
 */
export function useMutationState<TInput, TResult, TMeta extends FlowMeta = FlowMeta>(
  flow: FlowDefinition<TInput, TResult, TMeta, any>,
  options: UseMutationStateOptions<TInput> = {},
): MutationState<TInput, TResult> {
  const shared = useSettings().events;
  const events = useEvents(required(options.events ?? shared, "useMutationState", "events"));
  const { key, match } = options;
  // Bumped when an undo window ends, which no event reports.
  const [clock, setClock] = useState(0);

  const state = useMemo(
    () => getMutationState(events, flow, { key, match }),
    // `clock` recomputes `undoable` when a window ends.
    [events, flow, key, match, clock],
  );

  useEffect(() => {
    const ends = state.pendingRuns.flatMap((run) => (run.undoable && run.undoUntil !== undefined ? [run.undoUntil] : []));

    if (ends.length === 0) {
      return undefined;
    }

    const timer = setTimeout(() => setClock((value) => value + 1), Math.max(0, Math.min(...ends) - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [state]);

  return state;
}
