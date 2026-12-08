// The client side of the demo: the same flows an app would write, with the
// pretend server in place of server actions.
import {
  createFaultInjector,
  createFlow,
  createMutationEventStore,
  createResourceStore,
  defineResource,
} from "mutaflow";
import { createMemoryOutboxStorage, createMutationOutbox } from "mutaflow/outbox";

import { createDemoServer, type Todo } from "./server";

export type { Todo };
export type ClientTodo = Todo & { pending?: boolean };

export const todosKey = defineResource<ClientTodo[]>("todos");

const replace = (todos: ClientTodo[], id: string, todo: ClientTodo) => todos.map((item) => (item.id === id ? todo : item));

export function createDemo() {
  const server = createDemoServer();
  const store = createResourceStore({ [todosKey]: server.list() });
  const events = createMutationEventStore();
  const faults = createFaultInjector();

  const createTodo = createFlow({
    name: "createTodo",
    action: (input: { tempId: string; title: string }, context) => server.createTodo(input, context),
    optimistic: {
      target: todosKey,
      apply: (todos: ClientTodo[], input) => [...todos, { id: input.tempId, title: input.title, done: false, version: 0, pending: true }],
      onSuccess: (todos: ClientTodo[], result, input) => replace(todos, input.tempId, result),
    },
  });

  const toggleTodo = createFlow({
    name: "toggleTodo",
    // Two clicks on one todo are sent in order, not side by side.
    concurrency: { mode: "queue", key: (input: { id: string }) => input.id },
    // The version is the one this page last confirmed, read when the request is sent:
    // after an earlier toggle of the same todo was saved, or when the outbox sends it later.
    action: (input: { id: string; done: boolean }, context) => {
      const confirmed = store.getConfirmed?.(todosKey)?.find((todo) => todo.id === input.id);
      return server.toggleTodo({ ...input, version: confirmed?.version ?? 0 }, context);
    },
    optimistic: {
      target: todosKey,
      apply: (todos: ClientTodo[], input) => todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)),
      onSuccess: (todos: ClientTodo[], result) => replace(todos, result.id, result),
    },
  });

  const deleteTodo = createFlow({
    name: "deleteTodo",
    undo: { delayMs: 4000 },
    action: (input: { id: string; title: string }, context) => server.deleteTodo({ id: input.id }, context),
    optimistic: {
      target: todosKey,
      apply: (todos: ClientTodo[], input) => todos.filter((todo) => todo.id !== input.id),
    },
  });

  // Runs that got no answer (offline, a lost answer) wait here and are sent
  // again with the same mutation id.
  const outbox = createMutationOutbox({
    storage: createMemoryOutboxStorage(),
    flows: [createTodo, toggleTodo, deleteTodo],
    events,
    store,
    retryDelayMs: () => 5000,
  });

  return { server, store, events, faults, outbox, flows: { createTodo, toggleTodo, deleteTodo } };
}

export type Demo = ReturnType<typeof createDemo>;
