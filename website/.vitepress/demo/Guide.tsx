// The steps above the demo: what to do, what to watch for, and the few lines
// of the flows that make it happen.
import { useState } from "react";
import type { Fault } from "mutaflow";

export type GuideStep = {
  title: string;
  /** What to do, in the demo below. */
  todo: string;
  /** What happens, and where to look. */
  watch: string;
  /** The network preset the step needs, set by its button. */
  preset?: { label: string; fault: Fault | null };
  /** The code behind it, from `flows.ts` and `App.tsx`. */
  code: string;
  /** The feature page, relative to the site root. */
  link: { href: string; label: string };
};

export const GUIDE: GuideStep[] = [
  {
    title: "Instant, and in order",
    todo: "Tick “Buy oat milk” three times, quickly.",
    watch:
      "The box changes at once and the row shows saving… until the server answers. The server gets the three clicks one after another and saves each; the last one wins.",
    preset: { label: "Normal", fault: null },
    code: `const toggleTodo = createFlow({
  name: "toggleTodo",
  // Clicks on one todo are sent in order, each with the version the last one saved.
  concurrency: { mode: "queue", key: (input) => input.id },
  action: (input, context) => server.toggleTodo(input, context),
  optimistic: {
    target: todosKey,
    apply: (todos, input) => todos.map((t) => (t.id === input.id ? { ...t, done: input.done } : t)),
  },
});`,
    link: { href: "features/concurrency", label: "Concurrent Runs" },
  },
  {
    title: "Undo a delete",
    todo: "Delete a todo, then press Undo within 4 seconds.",
    watch: "The todo comes back and the server log stays empty: the request was never sent.",
    code: `const deleteTodo = createFlow({
  name: "deleteTodo",
  undo: { delayMs: 4000 }, // sent only after 4 s; cancel(flowId) before that
  action: (input, context) => server.deleteTodo(input, context),
  optimistic: { target: todosKey, apply: (todos, input) => todos.filter((t) => t.id !== input.id) },
});`,
    link: { href: "features/undo", label: "Undo Window" },
  },
  {
    title: "Go offline",
    todo: "Press Go offline, then tick or add a few todos. Then press Normal above the list.",
    watch:
      "Each change stays on screen, marked waiting, and the line under the list counts them. Back online, the outbox sends them within a few seconds, with the mutation ids they had.",
    preset: { label: "Offline", fault: { offline: true } },
    code: `const outbox = createMutationOutbox({
  storage: createMemoryOutboxStorage(), // IndexedDB in a real app
  flows: [createTodo, toggleTodo, deleteTodo],
  events, store,
});
outbox.start({ intervalMs: 3000 });

const toggle = useFlow(toggleTodo, { store, events, outbox });
const { pending, flush } = useOutbox(outbox); // "2 changes waiting. Send now"`,
    link: { href: "features/outbox", label: "Offline Outbox" },
  },
  {
    title: "Lose an answer",
    todo: "Press Lose the next answer, then tick a todo.",
    watch:
      "The server saves the change, but its answer never arrives. The retry sends the same mutation id, so the server log shows answered from the idempotency store: saved once, not twice.",
    preset: { label: "Lost answer", fault: { lostResponse: true, times: 1 } },
    code: `// Every attempt of a run carries the same context.mutationId.
const toggle = useFlow(toggleTodo, { store, events, outbox, retries: 1 });

// On the server, the answer is kept by that id:
export const toggleTodoAction = createMutationAction(toggleTodo, saveTodo,
  { revalidateTag, updateTag, revalidatePath },
  { idempotency: { store: createPostgresIdempotencyStore(sql) } },
);`,
    link: { href: "features/idempotency", label: "Idempotent Retries" },
  },
  {
    title: "Edit at the same time as Ann",
    todo: "Press Ann edits on a todo, as if a colleague renamed it, then tick that todo here.",
    watch:
      "The server refuses the old version and answers with the todo as it is now. Pick Apply mine on top or Keep theirs; the list never shows a state nobody saved.",
    preset: { label: "Normal", fault: null },
    code: `const run = await toggle.run({ id, done: true });
const conflict = run.status === "error" ? getConflict<Todo>(run.error) : undefined;
if (conflict) {
  // conflict.current is the todo as the server has it now.
  showChoice(conflict.current);
}`,
    link: { href: "features/conflicts", label: "Conflicts" },
  },
  {
    title: "See every run",
    todo: "Open Timeline, Faults and Time travel under the list, or the mutaflow button in the corner.",
    watch:
      "Each run with its events, retries and duration; Faults sets latency, a 5xx or a conflict per flow; Time travel steps through the runs. Errors there are the faults you set: the list stayed correct.",
    code: `import { MutaflowDevtools } from "@mutaflow/devtools";

// In development only:
<MutaflowDevtools store={events} faults={faults} outbox={outbox} />`,
    link: { href: "packages/devtools", label: "@mutaflow/devtools" },
  },
];

export function Guide({ base, onPreset }: { base: string; onPreset: (fault: Fault | null) => void }) {
  const [index, setIndex] = useState(0);
  const [showCode, setShowCode] = useState(false);
  const step = GUIDE[index];

  return (
    <section className="mf-card mf-guide" aria-label="Try this">
      <div className="mf-row mf-between">
        <strong>Try this</strong>
        <div className="mf-steps" role="tablist" aria-label="Steps">
          {GUIDE.map((item, i) => (
            <button
              key={item.title}
              type="button"
              role="tab"
              aria-selected={i === index}
              aria-label={`Step ${i + 1}: ${item.title}`}
              title={item.title}
              onClick={() => setIndex(i)}
            >
              {i + 1}
            </button>
          ))}
        </div>
      </div>
      <div role="tabpanel" data-testid="guide-step">
        <p className="mf-step-title">
          {index + 1}. {step.title}
        </p>
        <p>
          <strong>Do:</strong> {step.todo}
        </p>
        <p>
          <strong>Watch:</strong> {step.watch}
        </p>
      </div>
      <div className="mf-row mf-between">
        <div className="mf-row">
          {step.preset ? (
            <button type="button" onClick={() => onPreset(step.preset!.fault)}>
              {step.preset.label === "Offline"
                ? "Go offline"
                : step.preset.label === "Lost answer"
                  ? "Lose the next answer"
                  : "Clear the faults"}
            </button>
          ) : null}
          <button type="button" aria-expanded={showCode} onClick={() => setShowCode(!showCode)}>
            {showCode ? "Hide the code" : "Show the code"}
          </button>
          <a className="mf-muted" href={`${base}${step.link.href}`}>
            {step.link.label} →
          </a>
        </div>
        <div className="mf-row">
          <button type="button" disabled={index === 0} onClick={() => setIndex(index - 1)}>
            Back
          </button>
          <button type="button" disabled={index === GUIDE.length - 1} onClick={() => setIndex(index + 1)}>
            Next
          </button>
        </div>
      </div>
      {showCode ? (
        <pre className="mf-code">
          <code>{step.code}</code>
        </pre>
      ) : null}
    </section>
  );
}
