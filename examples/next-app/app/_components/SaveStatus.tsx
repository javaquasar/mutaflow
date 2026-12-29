"use client";

import { useMutationState } from "mutaflow/react";

import { toggleTodoFlow } from "../../lib/flows";

// Neither component starts a toggle: they read the runs of toggleTodoFlow from
// the event store of <Providers>, wherever they are rendered.

/** "Saving…" next to one todo while its toggle is on the way to the server. */
export function TodoSaveStatus({ id }: { id: string }) {
  const { pending, latest } = useMutationState(toggleTodoFlow, { key: id });

  if (pending) {
    return (
      <span role="status" style={{ color: "#425466", fontSize: 13 }}>
        Saving…
      </span>
    );
  }

  if (latest?.status === "error") {
    return (
      <span role="status" style={{ color: "#d1242f", fontSize: 13 }}>
        Not saved
      </span>
    );
  }

  return null;
}

/** How many todos have a toggle in flight, for the whole list. */
export function SavingSummary() {
  const { pendingRuns } = useMutationState(toggleTodoFlow);
  const todos = new Set(pendingRuns.map((run) => run.input.id)).size;

  return <div>Saving toggles: {todos === 0 ? "none" : `${todos} todo${todos === 1 ? "" : "s"}`}</div>;
}
