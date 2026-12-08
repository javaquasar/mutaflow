// A pretend server that lives in the page, so the demo runs on a static site.
// It behaves like the server actions of a real app: it answers after a
// network delay, remembers answers by mutation id (idempotency), and answers
// an edit made on an old version with a conflict.
import { conflictFailure, isActionFailure, type ActionFailure } from "mutaflow";

export type Todo = { id: string; title: string; done: boolean; version: number };

export type ServerLogEntry = {
  id: number;
  at: number;
  kind: "saved" | "replayed" | "conflict" | "other-user";
  text: string;
};

export type DemoServer = ReturnType<typeof createDemoServer>;

const seed: Todo[] = [
  { id: "1", title: "Buy oat milk", done: false, version: 1 },
  { id: "2", title: "Book the dentist", done: true, version: 1 },
  { id: "3", title: "Water the plants", done: false, version: 1 },
];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function createDemoServer(options: { latencyMs?: number } = {}) {
  let todos = seed.map((todo) => ({ ...todo }));
  let nextId = seed.length + 1;
  let logId = 0;
  let log: readonly ServerLogEntry[] = [];
  // Answers by mutation id: a retry of a saved change gets the saved answer.
  const answers = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  let latencyMs = options.latencyMs ?? 700;

  function record(kind: ServerLogEntry["kind"], text: string) {
    log = [{ id: ++logId, at: Date.now(), kind, text }, ...log].slice(0, 30);
    for (const listener of listeners) listener();
  }

  async function handle<T>(name: string, mutationId: string, change: () => T | ActionFailure<any>): Promise<T | ActionFailure<any>> {
    await sleep(latencyMs);

    if (answers.has(mutationId)) {
      record("replayed", `${name}: sent again, answered from the idempotency store (${mutationId.slice(0, 8)})`);
      return answers.get(mutationId) as T;
    }

    const result = change();
    if (isActionFailure(result)) {
      record("conflict", `${name}: refused, the todo changed meanwhile`);
    } else {
      answers.set(mutationId, result);
      record("saved", `${name}: saved (${mutationId.slice(0, 8)})`);
    }
    return result;
  }

  const find = (id: string) => todos.find((todo) => todo.id === id);

  return {
    list: (): Todo[] => todos.map((todo) => ({ ...todo })),
    getLog: () => log,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setLatency(ms: number) {
      latencyMs = ms;
    },

    createTodo(input: { tempId: string; title: string }, { mutationId }: { mutationId: string }) {
      return handle("createTodo", mutationId, () => {
        const todo: Todo = { id: String(nextId++), title: input.title, done: false, version: 1 };
        todos = [...todos, todo];
        return { ...todo };
      });
    },

    toggleTodo(input: { id: string; done: boolean; version: number }, { mutationId }: { mutationId: string }) {
      return handle("toggleTodo", mutationId, () => {
        const todo = find(input.id);
        if (!todo || todo.version !== input.version) {
          return conflictFailure({
            expectedVersion: input.version,
            currentVersion: todo?.version ?? null,
            ...(todo ? { current: { ...todo } } : {}),
          });
        }
        const saved = { ...todo, done: input.done, version: todo.version + 1 };
        todos = todos.map((item) => (item.id === saved.id ? saved : item));
        return { ...saved };
      });
    },

    deleteTodo(input: { id: string }, { mutationId }: { mutationId: string }) {
      return handle("deleteTodo", mutationId, () => {
        todos = todos.filter((todo) => todo.id !== input.id);
        return { id: input.id };
      });
    },

    /** Another user changes a todo: this page does not know until it saves. */
    editAsOtherUser(id: string) {
      const todo = find(id);
      if (!todo) return;
      const saved = { ...todo, title: `${todo.title.replace(/ \(Ann\)$/, "")} (Ann)`, version: todo.version + 1 };
      todos = todos.map((item) => (item.id === id ? saved : item));
      record("other-user", `Ann renamed "${todo.title}" in another browser (version ${saved.version})`);
    },
  };
}
