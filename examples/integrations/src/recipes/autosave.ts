// Recipe: autosave. Every keystroke updates the draft on screen; the server
// gets one request when typing pauses (and at least every 5 s), offline edits
// wait in the outbox as one entry, and leaving the page while a save is
// pending asks first.
import { useEffect } from "react";
import { createFlow, createMutationEventStore, createResourceStore } from "mutaflow";
import { createIndexedDbOutboxStorage, createMutationOutbox } from "mutaflow/outbox";
import { useMutationState } from "mutaflow/react";

export type Draft = { id: string; title?: string; body?: string };
export type DraftChange = Partial<Draft> & { id: string };

export const events = createMutationEventStore();
export const store = createResourceStore({ draft: { id: "d1", title: "", body: "" } as Draft });

/** The flow, given how to save (tests pass their own, and shorter waits). */
export function createSaveDraft(save: (change: DraftChange) => Promise<Draft>, wait = { delayMs: 800, maxWaitMs: 5_000 }) {
  return createFlow<DraftChange, Draft, Draft>({
    name: "saveDraft",
    action: (change) => save(change),
    coalesce: {
      key: (change) => change.id,
      merge: (earlier, later) => ({ ...earlier, ...later }), // later fields win
      ...wait,
    },
    optimistic: { target: "draft", apply: (draft, change) => ({ ...draft, ...change }) },
  });
}

export const saveDraft = createSaveDraft(async (change) => {
  const response = await fetch(`/api/drafts/${change.id}`, { method: "PATCH", body: JSON.stringify(change) });
  return response.json() as Promise<Draft>;
});

export const outbox = createMutationOutbox({ storage: createIndexedDbOutboxStorage(), flows: [saveDraft], events, store });

/** "Saving…", "Saved", or "Will save when online", for a status line. */
export function useSaveStatus(): string {
  const state = useMutationState(saveDraft, { events });
  useEffect(() => {
    if (!state.pending) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [state.pending]);

  if (state.pending) return "Saving…";
  return state.latest?.queued ? "Will save when online" : "Saved";
}

// In the editor:
//   const save = useFlow(saveDraft, { store, events, outbox });
//   <textarea value={draft.body} onChange={(event) => save.run({ id: draft.id, body: event.target.value })} />
