# Recipe: Autosave

Every keystroke shows at once. The server gets one request when typing pauses, and at least every few seconds. Offline edits wait in the outbox as one entry and stay on screen. Leaving the page while a save is pending asks first.

```ts
export const saveDraft = createFlow({
  name: "saveDraft",
  action: (change: DraftChange) => save(change),
  coalesce: {
    key: (change) => change.id,
    merge: (earlier, later) => ({ ...earlier, ...later }), // the later fields win
    delayMs: 800,                                          // send when typing pauses
    maxWaitMs: 5_000,                                      // but at least every 5 s
  },
  optimistic: { target: "draft", apply: (draft, change) => ({ ...draft, ...change }) },
});

export const outbox = createMutationOutbox({ storage: createIndexedDbOutboxStorage(), flows: [saveDraft], events, store });

export function useSaveStatus() {
  const state = useMutationState(saveDraft, { events });
  useEffect(() => {
    if (!state.pending) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [state.pending]);
  return state.pending ? "Saving…" : state.latest?.queued ? "Will save when online" : "Saved";
}
```

- **Send changes, not the document.** Each run carries the fields that changed, and `merge` combines them, so one request carries all of them.
- **Offline**, the merged runs are one outbox entry. The draft on screen keeps the merged change until the outbox sends it, after a reload too.
- **Going to another page of the app** while a save waits still sends it. The `beforeunload` warning is for closing the tab.
- **A conflict** with someone else's edit comes back as an `actionFailure` with `conflict`. See [Conflicts](../FEATURES.md#conflicts) for three-way merging.

The full example is [examples/integrations/src/recipes/autosave.ts](../../examples/integrations/src/recipes/autosave.ts); `tests/recipes.test.mjs` runs it.
