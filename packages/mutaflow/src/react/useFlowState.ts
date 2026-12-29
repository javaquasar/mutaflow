import type { FlowStage, MutationEventStore } from "../types.js";
import { required, useSettings } from "./MutaflowProvider.js";
import { useEvents } from "./useMutationEvents.js";

/**
 * The stage of the latest run of a flow (`flowName`), or of any flow that
 * reports to `store`: `"idle"`, `"optimistic"`, `"running"` and so
 * on. Enough for one status line. For runs in flight, per key, and how the last
 * run ended, use `useMutationState`. Without `store`, it reads the `events` of
 * the `MutaflowProvider`: `useFlowState("createTodo")`.
 */
export function useFlowState(flowName?: string): FlowStage;
export function useFlowState(store: MutationEventStore, flowName?: string): FlowStage;
export function useFlowState(first?: MutationEventStore | string, second?: string): FlowStage {
  const shared = useSettings().events;
  const [store, flowName] = typeof first === "object" ? [first, second] : [shared, first ?? second];
  const events = useEvents(required(store, "useFlowState", "events"));
  const filteredEvents = flowName ? events.filter((event) => event.flowName === flowName) : events;
  const lastEvent = filteredEvents[filteredEvents.length - 1];

  return lastEvent?.stage ?? "idle";
}
