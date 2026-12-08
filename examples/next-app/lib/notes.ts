import { unstable_cache } from "next/cache";

import { noteTags, type Note } from "./notes.mutation";

// Notes in memory, like lib/data.ts. Any note id opens a fresh note, so each
// visitor (and e2e test) gets its own.
const globalStore = globalThis as typeof globalThis & {
  __mutaflowExampleNotes?: Map<string, Note>;
  __mutaflowExampleNoteWrites?: Map<string, number>;
};

const notes = (globalStore.__mutaflowExampleNotes ??= new Map());
const writes = (globalStore.__mutaflowExampleNoteWrites ??= new Map());

function ensureNote(id: string): Note {
  let note = notes.get(id);

  if (!note) {
    note = { id, title: "Untitled", version: 1 };
    notes.set(id, note);
  }

  return note;
}

export function getNote(id: string) {
  return unstable_cache(
    async () => ({ ...ensureNote(id), writes: writes.get(id) ?? 0 }),
    ["notes.byId", id],
    { tags: noteTags(id) },
  )();
}

export function currentNote(id: string): Note | undefined {
  return notes.get(id);
}

/** A conditional write: `UPDATE notes SET ... WHERE id = $1 AND version = $2`. Slow on purpose. */
export async function renameIfVersion(id: string, title: string, version: number): Promise<Note | undefined> {
  await new Promise((resolve) => setTimeout(resolve, 800));
  const note = ensureNote(id);

  if (note.version !== version) {
    return undefined;
  }

  const updated = { id, title, version: version + 1 };
  notes.set(id, updated);
  writes.set(id, (writes.get(id) ?? 0) + 1);
  return updated;
}
