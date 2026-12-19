"use server";

import { conflictFailure } from "mutaflow";

import { action } from "../lib/action-client";
import { currentNote, renameIfVersion } from "../lib/notes";
import { renameNote } from "../lib/notes.mutation";

// - idempotency (from the action client): the outbox sends a rename made
//   offline again, maybe more than once; it is saved once.
// - precondition: a rename made on an old version is answered with a
//   conflict and the note as it is now, before the handler runs.
// - the write itself is conditional too, for a change between the check and the write.
export const renameNoteAction = action.mutation(
  renameNote,
  async (input) => {
    const updated = await renameIfVersion(input.id, input.title, input.version);
    const current = currentNote(input.id);
    return updated ?? conflictFailure({ expectedVersion: input.version, currentVersion: current?.version ?? null, current });
  },
  {
    precondition: {
      current: (input) => {
        const note = currentNote(input.id);
        return note && { version: note.version, value: note };
      },
    },
  },
);
