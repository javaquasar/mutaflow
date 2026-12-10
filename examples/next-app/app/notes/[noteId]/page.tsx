import Link from "next/link";

import { getNote } from "../../../lib/notes";
import { NoteEditor } from "./NoteEditor";

export default async function NotePage({ params }: { params: Promise<{ noteId: string }> }) {
  const { noteId } = await params;
  const note = await getNote(noteId);

  return (
    <main style={{ maxWidth: 560, margin: "0 auto", padding: 32, display: "grid", gap: 16 }}>
      <Link href="/">← Todos</Link>
      <h1 style={{ margin: 0 }} data-testid="note-title">
        {note.title}
      </h1>
      <p style={{ margin: 0, color: "#425466" }}>
        Open this page in two tabs, or go offline: an edit is saved once, shows in every tab, and an edit of an old version asks what to
        keep.
      </p>
      <dl style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "4px 16px", margin: 0 }}>
        <dt>Version</dt>
        <dd style={{ margin: 0 }} data-testid="note-version">
          {note.version}
        </dd>
        <dt>Saved writes</dt>
        <dd style={{ margin: 0 }} data-testid="note-writes">
          {note.writes}
        </dd>
      </dl>
      <NoteEditor key={note.version} note={{ id: note.id, title: note.title, version: note.version }} />
    </main>
  );
}
