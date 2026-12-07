import { useMemo } from "react";

import { getMutationState, type MutationState, type MutationStateFilter } from "../core/mutationState.js";
import type { FlowDefinition, FlowMeta, MutationEventStore } from "../types.js";
import { useMutationEvents } from "./useMutationEvents.js";

export type UseMutationStateOptions<TInput> = MutationStateFilter<TInput> & {
  /** The event store the flow reports to, the same one passed to `useFlow` or `useOptimisticFlow`. */
  events: MutationEventStore;
};

/**
 * Reads whether a flow, or one key of it, has runs in flight and how its last
 * run ended, from anywhere in the tree: a spinner on a list row, a "Saving…"
 * badge in the header.
 */
export function useMutationState<TInput, TResult, TMeta extends FlowMeta = FlowMeta>(
  flow: FlowDefinition<TInput, TResult, TMeta, any>,
  options: UseMutationStateOptions<TInput>,
): MutationState<TInput, TResult> {
  const events = useMutationEvents(options.events);
  const { key, match } = options;

  return useMemo(
    () => getMutationState(events, flow, { key, match }),
    [events, flow, key, match],
  );
}
