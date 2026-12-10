"use client";

import { useState } from "react";

import { getConflict, isFlowActionError } from "mutaflow";
import { useFlow, useMutationState, useOutbox } from "mutaflow/react";

import { noteEvents, noteOutbox, renameNoteFlow } from "../../../lib/note-flows";
import { renameNote, type Note, type RenameNoteInput } from "../../../lib/notes.mutation";

export function NoteEditor({ note }: { note: Note }) {
  const [title, setTitle] = useState(note.title);
  const [lastInput, setLastInput] = useState<RenameNoteInput | null>(null);
  const rename = useFlow(renameNoteFlow, { events: noteEvents, outbox: noteOutbox });
  // Runs of this note in any tab: `origin` is set on the runs of other tabs.
  const { pendingRuns, latest } = useMutationState(renameNoteFlow, { events: noteEvents, match: (input) => input.id === note.id });
  const { pending: unsaved, flush } = useOutbox(noteOutbox);
  const conflict = getConflict<Note>(rename.error);
  const savingElsewhere = pendingRuns.some((run) => run.origin);

  function save(input: RenameNoteInput) {
    setLastInput(input);
    rename.run(input).catch(() => {
      // Shown from rename.error.
    });
  }

  return (
    <div style={{ display: "grid", gap: 8 }}>
      <label style={{ display: "grid", gap: 4 }}>
        Title
        <input value={title} onChange={(event) => setTitle(event.target.value)} style={{ padding: 8 }} />
      </label>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button type="button" onClick={() => save({ id: note.id, title, version: note.version })}>
          Save
        </button>
        <span role="status" data-testid="note-status">
          {rename.pending
            ? "Saving…"
            : savingElsewhere
              ? "Saving in another tab…"
              : latest?.status === "success" && !latest.origin
                ? "Saved"
                : ""}
        </span>
      </div>
      {unsaved > 0 ? (
        <div data-testid="note-outbox" style={{ color: "#9a6700" }}>
          {unsaved} change{unsaved === 1 ? "" : "s"} not saved yet: offline.{" "}
          <button type="button" onClick={() => void flush({ force: true })}>
            Retry now
          </button>
        </div>
      ) : null}
      {conflict && lastInput ? (
        <div role="alert" style={{ display: "grid", gap: 8, padding: 12, border: "1px solid #d1242f", borderRadius: 8 }}>
          <span>
            Changed meanwhile: “{conflict.current?.title ?? "deleted"}” (version {String(conflict.currentVersion)}).
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            {conflict.currentVersion !== null ? (
              <button type="button" onClick={() => save(renameNote.rebase(lastInput, conflict))}>
                Keep mine
              </button>
            ) : null}
            <button type="button" onClick={() => window.location.reload()}>
              Use theirs
            </button>
          </div>
        </div>
      ) : isFlowActionError(rename.error) && !conflict ? (
        <div role="alert">{rename.error.message}</div>
      ) : null}
    </div>
  );
}
