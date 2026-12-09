// Mutaflow flows in an app that keeps its data in SWR.
"use client";
import { useEffect } from "react";
import useSWR, { SWRConfig, useSWRConfig } from "swr";
import { createFlow, createMutationEventStore } from "mutaflow";
import { useFlow } from "mutaflow/react";
import { createSwrStore, revalidateOnSuccess, useSwrStore } from "mutaflow/swr";

import { fetchTodos, toggle, toggleTodoAction, type Todo } from "./todos";

// Optimistic updates are layers over the SWR cache: a revalidation lands under them.
const store = createSwrStore();
const events = createMutationEventStore();

export const toggleTodoFlow = createFlow({
  name: "toggleTodo",
  action: toggleTodoAction,
  optimistic: { target: "/api/todos", apply: (todos: Todo[], input: { id: string; done: boolean }) => toggle(todos, input) },
  // Revalidates the "/api/todos" key after a success.
  invalidate: [{ kind: "tag", value: "/api/todos" }],
});

function Todos() {
  useSwrStore(store);
  const { mutate } = useSWRConfig();
  useEffect(() => revalidateOnSuccess(events, mutate), [mutate]);

  const { data: todos = [] } = useSWR<Todo[]>("/api/todos", fetchTodos);
  const toggleTodo = useFlow(toggleTodoFlow, { store, events });

  return (
    <ul>
      {todos.map((todo) => (
        <li key={todo.id}>
          <label>
            <input type="checkbox" checked={todo.done} onChange={() => void toggleTodo.run({ id: todo.id, done: !todo.done })} />
            {todo.title}
          </label>
        </li>
      ))}
    </ul>
  );
}

export function App() {
  return (
    <SWRConfig value={{ provider: store.provider }}>
      <Todos />
    </SWRConfig>
  );
}
