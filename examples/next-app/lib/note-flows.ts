"use client";

import { createMutationEventStore } from "mutaflow";
import { createIndexedDbOutboxStorage, createMemoryOutboxStorage, createMutationOutbox } from "mutaflow/outbox";
import { createTabSync } from "mutaflow/tabs";

import { renameNoteAction } from "../app/note-actions";
import { renameNote } from "./notes.mutation";

// The notes page has its own event store, shared with the other tabs: a
// rename in one tab shows "Saving…" in every tab that has the note open.
export const noteEvents = createMutationEventStore();

export const renameNoteFlow = renameNote.client(renameNoteAction);

// A rename made offline is kept in IndexedDB and sent when the browser is
// back online, also after a reload, with the same mutation id.
export const noteOutbox = createMutationOutbox({
  storage: typeof indexedDB === "undefined" ? createMemoryOutboxStorage() : createIndexedDbOutboxStorage(),
  flows: [renameNoteFlow],
  events: noteEvents,
});

if (typeof window !== "undefined") {
  createTabSync({ events: noteEvents, channel: "mutaflow-notes" });
  noteOutbox.start({ intervalMs: 5_000 });
}
