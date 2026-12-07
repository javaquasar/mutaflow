"use client";

import { useMutationState } from "mutaflow/react";

import { events, type ClientTodo } from "../../lib/client-store";
import { deleteTodoFlow } from "../../lib/flows";

/**
 * "Deleted. Undo" for every delete still in its undo window. useMutationState
 * re-renders when a window ends, so the toast goes away on its own.
 */
export function UndoToast({ todos, undo }: { todos: ClientTodo[]; undo: (flowId: string) => void }) {
  const { pendingRuns } = useMutationState(deleteTodoFlow, { events });
  const undoable = pendingRuns.filter((run) => run.undoable);

  if (undoable.length === 0) {
    return null;
  }

  return (
    <div style={{ display: "grid", gap: 6 }}>
      {undoable.map((run) => {
        const title = todos.find((todo) => todo.id === run.input.id)?.title ?? "Todo";

        return (
          <div
            key={run.flowId}
            role="status"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              padding: "8px 12px",
              borderRadius: 10,
              background: "#1f2933",
              color: "white",
              fontSize: 14,
            }}
          >
            <span>Deleted “{title}”.</span>
            <button
              type="button"
              onClick={() => undo(run.flowId)}
              style={{ border: 0, background: "transparent", color: "#8fd0ff", cursor: "pointer", fontWeight: 600 }}
            >
              Undo
            </button>
          </div>
        );
      })}
    </div>
  );
}
