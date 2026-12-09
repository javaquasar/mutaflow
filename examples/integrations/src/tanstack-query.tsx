// Mutaflow flows in an app that keeps its data in TanStack Query.
"use client";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { createFlow, createMutationEventStore } from "mutaflow";
import { createQueryCacheStore, invalidateQueriesOnSuccess, queryTarget } from "mutaflow/query";
import { useFlow } from "mutaflow/react";

import { fetchTodos, toggle, toggleTodoAction, type Todo } from "./todos";

const queryClient = new QueryClient();
// Optimistic updates are layers over the query cache: a refetch lands under them.
const store = createQueryCacheStore(queryClient);
const events = createMutationEventStore();

export const toggleTodoFlow = createFlow({
  name: "toggleTodo",
  action: toggleTodoAction,
  concurrency: { mode: "latest", key: (input) => input.id },
  optimistic: { target: queryTarget<Todo[]>(["todos"]), apply: toggle },
  // Refetches ["todos"] (and every key under it) after a success.
  invalidate: [{ kind: "tag", value: "todos" }],
});

function Todos() {
  const { data: todos = [] } = useQuery({ queryKey: ["todos"], queryFn: fetchTodos });
  const toggleTodo = useFlow(toggleTodoFlow, { store, events, retries: 2 });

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
  useEffect(() => invalidateQueriesOnSuccess(events, queryClient), []);

  return (
    <QueryClientProvider client={queryClient}>
      <Todos />
    </QueryClientProvider>
  );
}
