// Type-level tests: the undo window option and its state.
import { createFlow, createMutationEventStore, getMutationState, type FlowUndo } from "mutaflow";
import { defineMutation } from "mutaflow/next";

type DeleteInput = { id: string };

const deleteFlow = createFlow({
  name: "deleteTodo",
  undo: { delayMs: 5_000 },
  action: async (input: DeleteInput) => input.id,
});

// @ts-expect-error delayMs is required
createFlow({ action: async (input: DeleteInput) => input.id, undo: {} });

// @ts-expect-error the delay is a number of milliseconds
createFlow({ action: async (input: DeleteInput) => input.id, undo: { delayMs: "5s" } });

const deleteTodo = defineMutation<DeleteInput, string>({ name: "deleteTodo" });
export const deleteClientFlow = deleteTodo.client(async (input) => input.id, { undo: { delayMs: 3_000 } });

export const window: FlowUndo = { delayMs: 1 };

const events = createMutationEventStore();
export const undoUntil: number | undefined = getMutationState(events.getEvents(), deleteFlow).pendingRuns[0]?.undoUntil;
