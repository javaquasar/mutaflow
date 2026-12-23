"use client";

import type { ClientTodo } from "../../lib/client-store";

import { DevtoolsPane } from "./DevtoolsPane";
import { TodoShowcase } from "./TodoShowcase";

const cards = [
  {
    title: "1. Fire a mutation",
    body: "Pick a scenario and submit the form. Mutaflow runs the server action through a flow, from a plain <form action>.",
  },
  {
    title: "2. Watch optimistic UI",
    body: "A pending todo appears immediately through React useOptimistic, on top of the list the server rendered.",
  },
  {
    title: "3. Inspect the outcome",
    body: "Success revalidates the server data. Expected failures come back as field and form errors, even in production. Devtools keep the whole story visible.",
  },
];

export function DemoShell({ todos }: { todos: ClientTodo[] }) {
  return (
    <>
      <section
        style={{
          display: "grid",
          gap: 18,
          padding: 28,
          borderRadius: 28,
          background: "var(--panel)",
          border: "1px solid var(--line)",
          boxShadow: "var(--shadow)",
          backdropFilter: "blur(20px)",
        }}
      >
        <span style={{ fontSize: 12, letterSpacing: 1.6, textTransform: "uppercase", color: "var(--accent)" }}>Mutaflow example</span>
        <h1 style={{ margin: 0, fontSize: "clamp(2.4rem, 5vw, 4.6rem)", lineHeight: 1.02 }}>
          A todo list that shows changes before the server answers
        </h1>
        <p style={{ margin: 0, maxWidth: 860, color: "var(--muted)", fontSize: 18, lineHeight: 1.6 }}>
          Add a todo and see it at once, slow the server down, or make it refuse and watch the change roll back. The devtools panel shows
          every step. The code is short: start with lib/todos.mutation.ts, then app/actions.ts and lib/flows.ts.
        </p>
        <div
          style={{
            display: "grid",
            gap: 14,
            gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
          }}
        >
          {cards.map((card) => (
            <article
              key={card.title}
              style={{
                padding: 18,
                borderRadius: 20,
                background: "var(--panel-strong)",
                border: "1px solid var(--line)",
              }}
            >
              <h2 style={{ margin: "0 0 8px", fontSize: 19 }}>{card.title}</h2>
              <p style={{ margin: 0, color: "var(--muted)", lineHeight: 1.55 }}>{card.body}</p>
            </article>
          ))}
        </div>
      </section>

      <section
        style={{
          display: "grid",
          gap: 24,
          alignItems: "start",
          // Side by side when there is room, one under the other on a phone.
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))",
        }}
      >
        <TodoShowcase todos={todos} />
        <DevtoolsPane />
      </section>
    </>
  );
}
