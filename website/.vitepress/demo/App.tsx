import { useEffect, useMemo, useState, useSyncExternalStore, type FormEvent } from "react";
import { getConflict, installFaultInjector, type Fault, type MutationConflict } from "mutaflow";
import { useFlow, useMutationState, useOutbox, useResource } from "mutaflow/react";
import { FaultInjectionPanel, MutaflowDevtools, MutationTimelinePanel, MutationTimeTravelPanel } from "@mutaflow/devtools";

import { createDemo, todosKey, type ClientTodo, type Demo, type Todo } from "./flows";
import { Guide } from "./Guide";

type PendingConflict = { input: { id: string; done: boolean }; conflict: MutationConflict<Todo> };

/** Quick switches for the faults people try first; the full panel is under "Devtools". */
const PRESETS: Array<{ label: string; fault: Fault | null; hint: string }> = [
  { label: "Normal", fault: null, hint: "Every request is answered." },
  { label: "Offline", fault: { offline: true }, hint: "Requests fail without an answer: changes stay on screen and wait in the outbox." },
  {
    label: "Lost answer",
    fault: { lostResponse: true, times: 1 },
    hint: "The next request is saved, but its answer is lost: the retry gets the saved answer.",
  },
  {
    label: "Server error",
    fault: { serverError: 503, times: 2 },
    hint: "The next two attempts fail with 503: the flow retries once, then the outbox sends it later.",
  },
  { label: "Slow network", fault: { latencyMs: 2500 }, hint: "Every request waits 2.5 s more: the list does not." },
];

export function App() {
  // A new generation starts the demo over: list, server, outbox and events.
  const [generation, setGeneration] = useState(0);
  const demo = useMemo(createDemo, [generation]);

  useEffect(() => {
    // The outbox sends waiting changes every few seconds and when the browser goes online.
    const stop = demo.outbox.start({ intervalMs: 3000 });
    // Installed, so the outbox's runs get the faults too, not only the clicks.
    const uninstall = installFaultInjector(demo.faults);
    return () => {
      stop();
      uninstall();
    };
  }, [demo]);

  return <DemoApp key={generation} demo={demo} onReset={() => setGeneration((value) => value + 1)} />;
}

function DemoApp({ demo, onReset }: { demo: Demo; onReset: () => void }) {
  const { store, events, faults, outbox, flows, server } = demo;
  const options = { store, events, outbox, retries: 1 };
  const createTodo = useFlow(flows.createTodo, options);
  const toggleTodo = useFlow(flows.toggleTodo, options);
  const deleteTodo = useFlow(flows.deleteTodo, options);

  const todos = useResource(todosKey, store) ?? [];
  const confirmed = store.getConfirmed?.(todosKey) ?? [];
  const waiting = useOutbox(outbox);
  const deletes = useMutationState(flows.deleteTodo, { events });
  const toggles = useMutationState(flows.toggleTodo, { events });
  const faultList = useSyncExternalStore(
    faults.subscribe,
    () => JSON.stringify(faults.list()),
    () => "[]",
  );
  const activeFaults = (JSON.parse(faultList) as unknown[]).length;
  const [title, setTitle] = useState("");
  const [conflict, setConflict] = useState<PendingConflict | null>(null);
  const [tab, setTab] = useState<"timeline" | "faults" | "time-travel">("timeline");

  const savingIds = new Set(toggles.pendingRuns.map((run) => run.input.id));
  // The outbox records every run until the server answers; the ones that got
  // no answer yet (offline, a lost answer) are the ones waiting.
  const queuedEntries = waiting.entries.filter((entry) => entry.attempts > 0);
  const queuedIds = new Set(
    queuedEntries.map((entry) => (entry.input as { id?: string; tempId?: string }).id ?? (entry.input as { tempId?: string }).tempId ?? ""),
  );
  const undoable = deletes.pendingRuns.filter((run) => run.undoable);

  function preset(fault: Fault | null) {
    faults.clear();
    if (fault) faults.set("*", fault);
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    const text = title.trim();
    if (!text) return;
    setTitle("");
    await createTodo.run({ tempId: `temp-${Date.now()}`, title: text }).catch(() => {});
  }

  async function toggle(todo: ClientTodo) {
    const input = { id: todo.id, done: !todo.done };
    const run = await toggleTodo.run(input).catch(() => null);
    const found = run?.status === "error" ? getConflict<Todo>(run.error) : undefined;
    if (found) setConflict({ input, conflict: found });
  }

  function resolve(keep: "mine" | "theirs") {
    if (!conflict) return;
    const { input, conflict: found } = conflict;
    setConflict(null);
    // This page now knows the todo as the server has it.
    store.update(todosKey, (current = []) =>
      found.current
        ? current.map((todo) => (todo.id === input.id ? found.current! : todo))
        : current.filter((todo) => todo.id !== input.id),
    );
    if (keep === "mine" && found.current) void toggle({ ...found.current, done: !input.done });
  }

  return (
    <div className="mf-demo">
      <Guide base={(import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/"} onPreset={preset} />

      <section className="mf-card">
        <div className="mf-row mf-between">
          <strong>Network</strong>
          <span className="mf-row">
            <span className="mf-muted">
              Faults go through <code>createFaultInjector</code>, as in development.
            </span>
            <button
              type="button"
              className="mf-link"
              onClick={onReset}
              title="Start over: the three todos, an empty server log and no events"
            >
              Reset demo
            </button>
          </span>
        </div>
        <div className="mf-presets" role="group" aria-label="Network">
          {PRESETS.map((item) => {
            const pressed =
              item.fault === null ? activeFaults === 0 : JSON.stringify(faults.get("*") ?? null) === JSON.stringify(item.fault);
            return (
              <button key={item.label} type="button" aria-pressed={pressed} title={item.hint} onClick={() => preset(item.fault)}>
                {item.label}
              </button>
            );
          })}
        </div>
        <p className="mf-muted mf-hint">
          {PRESETS.find((item) => item.fault && JSON.stringify(faults.get("*") ?? null) === JSON.stringify(item.fault))?.hint ??
            (activeFaults ? "Custom faults are set in the Devtools tab." : PRESETS[0].hint)}
        </p>
      </section>

      <div className="mf-grid">
        <section className="mf-card" aria-label="Todos">
          <form className="mf-row" onSubmit={add}>
            <input aria-label="New todo" placeholder="What needs doing?" value={title} onChange={(event) => setTitle(event.target.value)} />
            <button type="submit">Add</button>
          </form>

          <ul className="mf-list">
            {todos.map((todo) => {
              const saved = confirmed.find((item) => item.id === todo.id);
              const queued = queuedIds.has(todo.id);
              const pending = !queued && (todo.pending || savingIds.has(todo.id) || (saved !== undefined && saved.done !== todo.done));
              return (
                <li key={todo.id} data-testid="todo" className={pending ? "mf-pending" : undefined}>
                  <label>
                    <input
                      type="checkbox"
                      aria-label={`Done: ${todo.title}`}
                      checked={todo.done}
                      disabled={todo.pending}
                      onChange={() => void toggle(todo)}
                    />
                    <span className={todo.done ? "mf-done" : undefined}>{todo.title}</span>
                  </label>
                  <span className="mf-badges">
                    {pending ? <span className="mf-badge">saving…</span> : null}
                    {queued ? <span className="mf-badge mf-warn">waiting</span> : null}
                    <button
                      type="button"
                      className="mf-link"
                      disabled={todo.pending}
                      onClick={() => server.editAsOtherUser(todo.id)}
                      title="Rename this todo on the server, as another user would"
                    >
                      Ann edits
                    </button>
                    <button
                      type="button"
                      className="mf-link"
                      disabled={todo.pending}
                      aria-label={`Delete ${todo.title}`}
                      onClick={() => void deleteTodo.run({ id: todo.id, title: todo.title }).catch(() => {})}
                    >
                      Delete
                    </button>
                  </span>
                </li>
              );
            })}
            {todos.length === 0 ? <li className="mf-muted">Nothing left. Add a todo above.</li> : null}
          </ul>

          {undoable.map((run) => (
            <div key={run.flowId} className="mf-toast" role="status">
              Deleted “{(run.input as { title: string }).title}”.
              <button type="button" onClick={() => deleteTodo.cancel(run.flowId)}>
                Undo
              </button>
            </div>
          ))}

          {conflict ? (
            <div className="mf-conflict" role="alert">
              <p>
                {conflict.conflict.current ? (
                  <>
                    Ann changed this todo meanwhile: it is now “{conflict.conflict.current.title}”,{" "}
                    {conflict.conflict.current.done ? "done" : "not done"}. You marked it {conflict.input.done ? "done" : "not done"}.
                  </>
                ) : (
                  <>Ann deleted this todo meanwhile.</>
                )}{" "}
                Your change was not saved.
              </p>
              <div className="mf-row">
                {conflict.conflict.current ? (
                  <button type="button" onClick={() => resolve("mine")}>
                    Apply mine on top
                  </button>
                ) : null}
                <button type="button" onClick={() => resolve("theirs")}>
                  Keep theirs
                </button>
              </div>
            </div>
          ) : null}

          <div className="mf-row mf-between mf-outbox">
            <span data-testid="outbox">
              {queuedEntries.length > 0
                ? `${queuedEntries.length} change${queuedEntries.length === 1 ? "" : "s"} waiting in the outbox.`
                : waiting.pending > 0
                  ? "Saving…"
                  : "All changes are saved."}
            </span>
            {queuedEntries.length > 0 ? (
              <button type="button" onClick={() => void waiting.flush({ force: true })}>
                Send now
              </button>
            ) : null}
          </div>
        </section>

        <ServerPanel demo={demo} />
      </div>

      <section className="mf-card mf-devtools">
        <p className="mf-muted">
          What the devtools record for each run. Errors and cancelled runs here are the faults you set and the deletes you undid; the list
          above stayed correct through them.{" "}
          <button type="button" className="mf-link" onClick={onReset}>
            Reset demo
          </button>{" "}
          to start over.
        </p>
        <div className="mf-tabs" role="tablist">
          {(["timeline", "faults", "time-travel"] as const).map((name) => (
            <button key={name} type="button" role="tab" aria-selected={tab === name} onClick={() => setTab(name)}>
              {name === "timeline" ? "Timeline" : name === "faults" ? "Faults" : "Time travel"}
            </button>
          ))}
        </div>
        {tab === "timeline" ? <MutationTimelinePanel store={events} maxItems={12} /> : null}
        {tab === "faults" ? <FaultInjectionPanel injector={faults} flowNames={["createTodo", "toggleTodo", "deleteTodo"]} /> : null}
        {tab === "time-travel" ? <MutationTimeTravelPanel store={events} /> : null}
      </section>

      {/* The same panels as a floating overlay, as an app would add it in development. */}
      {/* Hidden on narrow screens, where it would cover the panels above. */}
      <div className="mf-overlay">
        <MutaflowDevtools store={events} faults={faults} outbox={outbox} storageKey="mutaflow-demo-devtools" />
      </div>
    </div>
  );
}

function ServerPanel({ demo }: { demo: Demo }) {
  const log = useSyncExternalStore(demo.server.subscribe, demo.server.getLog, demo.server.getLog);

  return (
    <section className="mf-card" aria-label="Server">
      <strong>Server</strong>
      <p className="mf-muted">What reached the pretend server. It keeps answers by mutation id and checks versions.</p>
      <ol className="mf-log" data-testid="server-log">
        {log.map((entry) => (
          <li key={entry.id} className={`mf-log-${entry.kind}`}>
            <time>{new Date(entry.at).toLocaleTimeString()}</time> {entry.text}
          </li>
        ))}
        {log.length === 0 ? <li className="mf-muted">No requests yet.</li> : null}
      </ol>
    </section>
  );
}
