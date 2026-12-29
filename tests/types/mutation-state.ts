// Type-level tests: useMutationState and getMutationState are typed by the flow.
import { createFlow, createMutationEventStore, getMutationState, type MutationState } from "mutaflow";
import { useMutationState } from "mutaflow/react";

type SaveInput = { id: string; text: string };
type Saved = { id: string; savedAt: number };

const events = createMutationEventStore();
const saveFlow = createFlow({
  name: "saveNote",
  concurrency: { mode: "latest", key: (input: SaveInput) => input.id },
  action: async (input: SaveInput): Promise<Saved> => ({ id: input.id, savedAt: Date.now() }),
});

export function useBadge(id: string) {
  const state = useMutationState(saveFlow, { events, key: id });
  const firstText: string | undefined = state.pendingRuns[0]?.input.text;
  const savedAt: number | undefined = state.latest?.result?.savedAt;
  return { pending: state.pending, firstText, savedAt };
}

export function useMatch() {
  return useMutationState(saveFlow, { events, match: (input) => input.text.length > 0 });
}

export function useWrongMatch() {
  // @ts-expect-error match reads the flow input
  return useMutationState(saveFlow, { events, match: (input) => input.missing });
}

// The event store comes from <MutaflowProvider>.
export function useSharedStore() {
  return useMutationState(saveFlow, { key: "a" });
}

export const summary: MutationState<SaveInput, Saved> = getMutationState(events.getEvents(), saveFlow, { key: 1 });
// @ts-expect-error the result type comes from the flow
export const wrongSummary: MutationState<SaveInput, string> = getMutationState(events.getEvents(), saveFlow);
