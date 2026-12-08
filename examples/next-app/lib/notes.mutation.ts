// The rename of a note, shared by the server action and the client flow.
// It carries the version the user edited, so an edit of a note that changed
// meanwhile (in another tab, by another user) comes back as a conflict.
import { z } from "zod";

import { cacheTags, consistency, createInvalidationRegistry, defineMutation, defineTags } from "mutaflow/next";

export const noteInvalidation = createInvalidationRegistry({
  tags: defineTags((tags) => ({
    notes: { byId: (id: string) => tags.notes.byId(id) },
  })),
});

/** The cache tags of a note read, the same strings the rename invalidates. */
export const noteTags = (id: string) => cacheTags(noteInvalidation.tags.notes.byId(id));

export const renameNoteInput = z.object({
  id: z.string().min(1),
  title: z.string().trim().min(1, "Title is required"),
  version: z.number().int(),
});

export type RenameNoteInput = z.infer<typeof renameNoteInput>;

export type Note = { id: string; title: string; version: number };

export const renameNote = defineMutation<RenameNoteInput, Note>({
  name: "renameNote",
  input: renameNoteInput,
  version: { read: (input) => input.version, write: (input, version) => ({ ...input, version: Number(version) }) },
  consistency: ({ result }) => consistency.immediate({ tags: [noteInvalidation.tags.notes.byId(result.id)] }),
});
