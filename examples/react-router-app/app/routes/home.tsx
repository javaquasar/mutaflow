import { getConflict, getFormErrors } from "mutaflow";
import type { MutationResponseBody } from "mutaflow/http";
import { useFlowForm, useOptimisticFlow, useOutbox } from "mutaflow/react";
import { useState, useSyncExternalStore } from "react";
import { redirect, useRevalidator } from "react-router";

import { handleCreateTodo } from "../lib/create-todo.server";
import { listTodos } from "../lib/data.server";
import { createTodoFlow, events, outbox, renameTodoFlow, toggleTodoFlow, type ShownTodo } from "../lib/flows";
import type { RenameTodoInput, Todo } from "../lib/todos.mutation";
import type { Route } from "./+types/home";

export async function loader(): Promise<{ todos: ShownTodo[] }> {
  return { todos: await listTodos() };
}

// Only the form posts here, and only before the page is hydrated: a plain
// HTML form needs a page as the answer, not the JSON of api/todos/create.
export async function action(args: Route.ActionArgs) {
  const response = await handleCreateTodo(args);
  const body = (await response.json()) as MutationResponseBody<Todo>;

  // A redirect, so a reload of the page does not post the form again.
  return body.ok ? redirect("/") : { failure: body.failure };
}

const subscribeNever = () => () => {};

export default function Home({ loaderData, actionData }: Route.ComponentProps) {
  // The flows post with fetch, which React Router does not see: `refresh`
  // loads the todos again, and each optimistic update stays until they are here.
  const { revalidate: refresh } = useRevalidator();
  const form = useFlowForm(createTodoFlow, { state: loaderData.todos, events, refresh, retries: 1 });
  const toggle = useOptimisticFlow(toggleTodoFlow, form.state, { events, refresh, onError: reportFailure });
  const rename = useOptimisticFlow(renameTodoFlow, toggle.state, { events, refresh, outbox });
  const waiting = useOutbox(outbox);

  const [listError, setListError] = useState<string>();
  const [conflict, setConflict] = useState<{ mine: RenameTodoInput; theirs: Todo }>();
  const hydrated = useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );

  function reportFailure(error: unknown) {
    setListError(getFormErrors(error)?.formErrors[0] ?? "Could not save the change. Try again.");
    // The failure may mean the list is out of date, e.g. the todo is gone.
    void refresh();
  }

  async function save(input: RenameTodoInput) {
    setConflict(undefined);
    setListError(undefined);
    const result = await rename.run(input);

    // Queued: offline, the outbox sends it later.
    if (result.status !== "error" || result.queued) return;

    const theirs = getConflict(result.error)?.current as Todo | undefined;
    if (theirs) {
      setConflict({ mine: { ...input, version: theirs.version }, theirs });
    } else {
      reportFailure(result.error);
    }
  }

  const titleErrors = form.fieldErrors.title ?? (form.formState.status === "idle" ? actionData?.failure.fieldErrors?.title : undefined);

  return (
    <main>
      <h1>Todos</h1>

      <form
        // Before hydration a plain HTML form that posts to this page; then the flow.
        {...(hydrated ? { action: form.action } : { method: "post", action: "/?index" })}
      >
        <input type="text" name="title" aria-label="New todo" defaultValue={form.values.title ?? ""} />
        <button disabled={form.pending}>{form.pending ? "Adding…" : "Add"}</button>
      </form>
      {titleErrors?.map((message) => (
        <p key={message} role="alert">
          {message}
        </p>
      ))}
      {form.formState.status === "error" ? <p role="alert">Could not add the todo. Try again.</p> : null}
      {listError ? <p role="alert">{listError}</p> : null}

      {conflict ? (
        <p role="alert">
          Someone renamed it to “{conflict.theirs.title}”.{" "}
          <button type="button" onClick={() => void save(conflict.mine)}>
            Keep “{conflict.mine.title}”
          </button>
        </p>
      ) : null}
      {waiting.pending > 0 ? <p role="status">{waiting.pending} not saved yet</p> : null}

      <ul>
        {rename.state.map((todo) => (
          <TodoRow
            key={todo.id}
            todo={todo}
            onToggle={() => {
              setListError(undefined);
              void toggle.run({ id: todo.id, done: !todo.done });
            }}
            onRename={(title) => void save({ id: todo.id, title, version: todo.version })}
          />
        ))}
      </ul>
    </main>
  );
}

function TodoRow({ todo, onToggle, onRename }: { todo: ShownTodo; onToggle: () => void; onRename: (title: string) => void }) {
  // The title being edited; undefined while the row only shows the todo.
  const [draft, setDraft] = useState<string>();

  if (draft !== undefined) {
    return (
      <li>
        <input type="text" aria-label="New title" value={draft} onChange={(event) => setDraft(event.target.value)} />
        <button
          type="button"
          disabled={!draft.trim()}
          onClick={() => {
            setDraft(undefined);
            onRename(draft.trim());
          }}
        >
          Save
        </button>
      </li>
    );
  }

  return (
    <li data-pending={todo.pending || undefined}>
      <input type="checkbox" checked={todo.done} disabled={todo.pending} aria-label={`Done: ${todo.title}`} onChange={onToggle} />
      <span style={{ flex: 1 }}>{todo.title}</span>
      <button type="button" disabled={todo.pending} aria-label={`Rename: ${todo.title}`} onClick={() => setDraft(todo.title)}>
        Rename
      </button>
    </li>
  );
}
