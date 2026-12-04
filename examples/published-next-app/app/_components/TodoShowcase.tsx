"use client";

import { useState } from "react";

import { FlowFormValidationError } from "mutaflow";
import { useFlowForm, useFlowState, useMutationEvents } from "mutaflow/react";

import { events, type ClientTodo } from "../../lib/client-store";
import { createTodoFlow } from "../../lib/flows";
import type { CreateTodoInput, DemoMode } from "../../lib/todo-contract";

const scenarioCopy = {
  fast: "Fast success: the optimistic item appears and the revalidated server list replaces it almost immediately.",
  slow: "Slow success: the optimistic item stays visible longer so you can inspect the transition.",
  error: "Server failure: the action returns actionFailure, the optimistic item rolls back and the message is shown below the form.",
} as const satisfies Record<DemoMode, string>;

function isDemoMode(value: unknown): value is DemoMode {
  return typeof value === "string" && value in scenarioCopy;
}

// Client-side validation runs before the flow, so an empty title never reaches the server.
// With zod or another Standard Schema library, use `formParser(schema)` instead.
function parseTodo(formData: FormData): CreateTodoInput {
  const title = String(formData.get("title") ?? "").trim();
  const mode = formData.get("mode");

  if (!title) {
    throw new FlowFormValidationError({ fieldErrors: { title: ["Title is required"] } });
  }

  return { title, mode: isDemoMode(mode) ? mode : "fast" };
}

export function TodoShowcase({ todos: serverTodos }: { todos: ClientTodo[] }) {
  const [mode, setMode] = useState<DemoMode>("fast");
  // serverTodos comes from the Server Component and is refreshed by the
  // contract revalidation; form.state adds the in-flight optimistic items.
  const form = useFlowForm(createTodoFlow, {
    parse: parseTodo,
    state: serverTodos,
    events,
    retries: 1,
    meta: { source: "published-next-app" },
  });
  const todos = form.state;
  const flowState = useFlowState(events, "createTodoAction");
  const mutationEvents = useMutationEvents(events);
  const latestEvent = mutationEvents[mutationEvents.length - 1];
  const titleError = form.fieldErrors.title?.[0];
  // Anything that is not an expected failure: a network error, or an unexpected
  // server error whose message Next.js hides in production.
  const unexpectedError =
    form.formState.status === "error" && form.formErrors.length === 0 && !titleError
      ? ["Could not run the mutation. Try again."]
      : [];
  const errorMessages = [...form.formErrors, ...unexpectedError];

  return (
    <section
      style={{
        display: "grid",
        gap: 18,
        padding: 24,
        borderRadius: 24,
        background: "var(--panel)",
        border: "1px solid var(--line)",
        boxShadow: "var(--shadow)",
      }}
    >
      <div style={{ display: "grid", gap: 6 }}>
        <span style={{ fontSize: 12, letterSpacing: 1.4, textTransform: "uppercase", color: "var(--accent)" }}>
          Interactive flow
        </span>
        <h2 style={{ margin: 0, fontSize: 32 }}>Trigger an optimistic mutation and watch what changes</h2>
        <p style={{ margin: 0, color: "var(--muted)", lineHeight: 1.6 }}>{scenarioCopy[mode]}</p>
      </div>

      {/* Outside the form: React resets the form after each submission, which
          would put the select back to its first option while `mode` keeps the
          chosen scenario. The hidden input below sends `mode` with the form. */}
      <div style={{ display: "grid", gap: 8 }}>
        <label htmlFor="scenario" style={{ fontSize: 14, color: "var(--muted)" }}>
          Scenario
        </label>
        <select
          id="scenario"
          value={mode}
          onChange={(event) => setMode(isDemoMode(event.target.value) ? event.target.value : "fast")}
          style={{
            padding: "14px 16px",
            borderRadius: 14,
            border: "1px solid var(--line)",
            background: "white",
          }}
        >
          <option value="fast">Fast success</option>
          <option value="slow">Slow success</option>
          <option value="error">Server error</option>
        </select>
      </div>
      <form action={form.action} style={{ display: "grid", gap: 12 }}>
        <input type="hidden" name="mode" value={mode} />
        <div style={{ display: "grid", gap: 8 }}>
          <label htmlFor="todo-title" style={{ fontSize: 14, color: "var(--muted)" }}>
            Todo title
          </label>
          <input
            id="todo-title"
            name="title"
            // React resets the form after each submission; keep what was typed when it failed.
            defaultValue={form.values.title ?? ""}
            aria-invalid={Boolean(titleError)}
            aria-describedby={titleError ? "todo-title-error" : undefined}
            placeholder="Ship publish-ready consumer example"
            style={{
              padding: "14px 16px",
              borderRadius: 14,
              border: `1px solid ${titleError ? "var(--danger)" : "var(--line)"}`,
              background: "white",
            }}
          />
          {titleError ? (
            <span id="todo-title-error" role="alert" style={{ color: "var(--danger)", fontSize: 14 }}>
              {titleError}
            </span>
          ) : null}
        </div>


        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <button
            type="submit"
            disabled={form.pending}
            style={{
              padding: "13px 18px",
              borderRadius: 14,
              border: 0,
              background: form.pending ? "#d8b49b" : "var(--accent)",
              color: "white",
              cursor: form.pending ? "default" : "pointer",
            }}
          >
            {form.pending ? "Running mutation..." : "Run flow"}
          </button>
          <button
            type="button"
            onClick={() => form.cancel()}
            disabled={!form.pending}
            style={{
              padding: "13px 18px",
              borderRadius: 14,
              border: "1px solid var(--line)",
              background: "white",
            }}
          >
            Cancel latest
          </button>
        </div>
      </form>

      <div
        style={{
          display: "grid",
          gap: 12,
          gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
        }}
      >
        {[
          { label: "Hook stage", value: form.stage },
          { label: "Event stage", value: flowState },
          { label: "Active runs", value: String(form.activeCount) },
          { label: "Last event", value: latestEvent?.type ?? "none" },
        ].map((item) => (
          <div
            key={item.label}
            style={{
              padding: 16,
              borderRadius: 18,
              border: "1px solid var(--line)",
              background: "var(--panel-strong)",
            }}
          >
            <div style={{ fontSize: 13, color: "var(--muted)" }}>{item.label}</div>
            <div style={{ marginTop: 6, fontSize: 22, fontWeight: 700 }}>{item.value}</div>
          </div>
        ))}
      </div>

      <div style={{ display: "grid", gap: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "baseline" }}>
          <h3 style={{ margin: 0, fontSize: 22 }}>Server data with optimistic items</h3>
          <span style={{ color: "var(--muted)", fontSize: 14 }}>{todos.length} visible items</span>
        </div>

        <ul style={{ display: "grid", gap: 10, listStyle: "none", margin: 0, padding: 0 }}>
          {todos.map((todo) => (
            <li
              key={todo.id}
              style={{
                display: "grid",
                gap: 6,
                padding: 16,
                borderRadius: 18,
                border: "1px solid var(--line)",
                background: todo.pending ? "var(--accent-soft)" : "white",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                <strong>{todo.title}</strong>
                <span
                  style={{
                    color: todo.pending ? "var(--accent)" : "var(--success)",
                    fontSize: 13,
                    textTransform: "uppercase",
                    letterSpacing: 1,
                  }}
                >
                  {todo.pending ? "optimistic" : "persisted"}
                </span>
              </div>
              <code style={{ color: "var(--muted)", fontSize: 13 }}>{todo.id}</code>
            </li>
          ))}
        </ul>
      </div>

      {errorMessages.length > 0 ? (
        <div
          role="alert"
          style={{
            display: "grid",
            gap: 4,
            padding: 14,
            borderRadius: 16,
            background: "rgba(166, 59, 40, 0.1)",
            border: "1px solid rgba(166, 59, 40, 0.28)",
            color: "var(--danger)",
          }}
        >
          {errorMessages.map((message) => (
            <span key={message}>{message}</span>
          ))}
        </div>
      ) : null}
    </section>
  );
}
