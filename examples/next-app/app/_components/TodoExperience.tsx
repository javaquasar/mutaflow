"use client";

import { useState } from "react";

import { getFormErrors } from "mutaflow";
import { useFlowForm, useFlowState, useMutationEvents, useOptimisticFlow } from "mutaflow/react";

import { events, type ClientTodo } from "../../lib/client-store";
import { createTodoFormAction } from "../actions";
import { createTodoFlow, deleteTodoFlow, toggleTodoFlow } from "../../lib/flows";
import { SavingSummary, TodoSaveStatus } from "./SaveStatus";
import { UndoToast } from "./UndoToast";

// What a failed toggle or delete says, for the line above the list: the
// server's message ("This todo no longer exists", or handleError's for a bug).
function failureMessage(error: unknown) {
  return getFormErrors(error)?.formErrors[0] ?? "Could not save the change. Try again.";
}

export function TodoExperience({ todos: serverTodos }: { todos: ClientTodo[] }) {
  const [listError, setListError] = useState<string | null>(null);
  // serverTodos comes from the Server Component and is refreshed by the
  // contract revalidation; form.state adds the in-flight optimistic items.
  // The flow brings createTodo's parse: the form is validated with the shared
  // schema before the flow runs, so an empty title never reaches the server.
  // Until the page is hydrated, the form posts to createTodoFormAction, so it
  // works before JavaScript has loaded; after that, it runs the flow.
  const form = useFlowForm(createTodoFlow, { state: serverTodos, events, retries: 1, formAction: createTodoFormAction });
  // The toggle's optimistic state sits on top of the form's: a new todo and a
  // checked box both show at once.
  const toggle = useOptimisticFlow(toggleTodoFlow, form.state, {
    events,
    onSuccess: () => setListError(null),
    onError: (error) => setListError(failureMessage(error)),
  });
  // Deletes hide the todo at once and reach the server after the undo window.
  const remove = useOptimisticFlow(deleteTodoFlow, toggle.state, {
    events,
    onSuccess: () => setListError(null),
    onError: (error) => setListError(failureMessage(error)),
  });
  const todos = remove.state;
  const flowState = useFlowState(events, "createTodoAction");
  const mutationEvents = useMutationEvents(events);
  const titleError = form.fieldErrors.title?.[0];

  return (
    <section style={{ display: "grid", gap: 16 }}>
      <form action={form.action} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input
          name="title"
          // React resets the form after each submission; keep what was typed when it failed.
          defaultValue={form.values.title ?? ""}
          aria-invalid={Boolean(titleError)}
          placeholder="Create a todo through a real server action"
          style={{
            minWidth: 320,
            flex: 1,
            padding: "12px 14px",
            borderRadius: 10,
            border: `1px solid ${titleError ? "#d1242f" : "#c7d7e6"}`,
            background: "white",
          }}
        />
        <button
          type="submit"
          disabled={form.pending}
          style={{
            padding: "12px 16px",
            borderRadius: 10,
            border: 0,
            background: form.pending ? "#8fb4da" : "#145da0",
            color: "white",
          }}
        >
          {form.pending ? "Creating..." : "Create todo"}
        </button>
        <button
          type="button"
          disabled={!form.pending}
          onClick={() => form.cancel()}
          style={{
            padding: "12px 16px",
            borderRadius: 10,
            border: "1px solid #d0d7de",
            background: "white",
          }}
        >
          Cancel latest
        </button>
      </form>

      {titleError ? (
        <div role="alert" style={{ color: "#d1242f", fontSize: 14 }}>
          {titleError}
        </div>
      ) : null}
      {form.formErrors.map((message) => (
        <div key={message} role="alert" style={{ color: "#d1242f", fontSize: 14 }}>
          {message}
        </div>
      ))}
      {form.formState.status === "error" ? (
        <div role="alert" style={{ color: "#d1242f", fontSize: 14 }}>
          Could not create the todo. Try again.
        </div>
      ) : null}

      <div style={{ display: "grid", gap: 4, color: "#425466", fontSize: 14 }}>
        <div>Hook stage: {form.stage}</div>
        <div>Event stage: {flowState}</div>
        <div>Current flow id: {form.currentFlowId ?? "none"}</div>
        <div>Active count: {form.activeCount}</div>
        <div>Event count: {mutationEvents.length}</div>
        <SavingSummary />
      </div>

      {listError ? (
        <div role="alert" style={{ color: "#d1242f", fontSize: 14 }}>
          {listError}
        </div>
      ) : null}

      <UndoToast todos={toggle.state} undo={(flowId) => remove.cancel(flowId)} />

      <ul style={{ display: "grid", gap: 8, listStyle: "none", padding: 0, margin: 0 }}>
        {todos.map((todo) => (
          <li
            key={todo.id}
            style={{
              padding: "12px 14px",
              borderRadius: 12,
              border: "1px solid #dce7f2",
              background: todo.pending ? "#eef6ff" : "white",
            }}
          >
            <label style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <input
                type="checkbox"
                checked={todo.done}
                // A todo that is still being created has no server id yet.
                disabled={todo.pending}
                aria-label={`Done: ${todo.title}`}
                onChange={() => {
                  void toggle.run({ id: todo.id, done: !todo.done });
                }}
              />
              <strong style={{ textDecoration: todo.done ? "line-through" : "none" }}>{todo.title}</strong>
              {todo.pending ? <span> (pending)</span> : <TodoSaveStatus id={todo.id} />}
            </label>
            {todo.pending ? null : (
              <button
                type="button"
                aria-label={`Delete: ${todo.title}`}
                onClick={() => {
                  void remove.run({ id: todo.id });
                }}
                style={{ marginTop: 6, border: "1px solid #d0d7de", borderRadius: 8, background: "white", padding: "2px 10px" }}
              >
                Delete
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
