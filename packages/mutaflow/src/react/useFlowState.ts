import { useMutationEvents } from "./useMutationEvents.js";

import type { FlowStage, MutationEventStore } from "../types.js";

/**
 * The stage of the latest run of a flow (`flowName`), or of any flow that
 * reports to `store`: `"idle"`, `"optimistic"`, `"running"` and so
 * on. Enough for one status line. For runs in flight, per key, and how the last
 * run ended, use `useMutationState`.
 */
export function useFlowState(store: MutationEventStore, flowName?: string): FlowStage {
  const events = useMutationEvents(store);
  const filteredEvents = flowName
    ? events.filter((event) => event.flowName === flowName)
    : events;
  const lastEvent = filteredEvents[filteredEvents.length - 1];

  return lastEvent?.stage ?? "idle";
}
