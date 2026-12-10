// Migrating a TanStack Query useMutation to mutaflow. The query stays; the
// mutation's onMutate / onError / onSettled become one flow, and the cache
// is the store, so concurrent changes roll back one by one.
import { QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFlow, createMutationEventStore } from "mutaflow";
import { createQueryCacheStore, invalidateQueriesOnSuccess, queryTarget } from "mutaflow/query";
import { useFlow } from "mutaflow/react";

import { fetchTodos, toggleTodoAction, type Todo } from "../todos";

// Before
export function useToggleTodoBefore() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: toggleTodoAction,
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: ["todos"] });
      const previous = queryClient.getQueryData<Todo[]>(["todos"]);
      queryClient.setQueryData<Todo[]>(["todos"], (todos = []) =>
        todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)),
      );
      return { previous };
    },
    // Restores the snapshot: it also undoes any other change made meanwhile.
    onError: (_error, _input, context) => queryClient.setQueryData(["todos"], context?.previous),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["todos"] }),
    retry: 1,
  });
}

// After
export const queryClient = new QueryClient();
export const store = createQueryCacheStore(queryClient);
export const events = createMutationEventStore();
invalidateQueriesOnSuccess(events, queryClient); // onSettled: invalidates the flow's tags

export function createToggleTodo(action: (input: { id: string; done: boolean }) => Promise<Todo>) {
  return createFlow({
    name: "toggleTodo",
    action,
    concurrency: { mode: "latest", key: (input: { id: string; done: boolean }) => input.id },
    optimistic: {
      target: queryTarget(["todos"]),
      apply: (todos: Todo[] = [], input: { id: string; done: boolean }) =>
        todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)),
    },
    invalidate: [{ kind: "tag", value: "todos" }],
  });
}

export const toggleTodo = createToggleTodo(toggleTodoAction);

export function TodoRow({ todo }: { todo: Todo }) {
  useQuery({ queryKey: ["todos"], queryFn: fetchTodos });
  // mutation.mutate(input)  ->  toggle.run(input); isPending -> pending; error -> error
  const toggle = useFlow(toggleTodo, { store, events, retries: 1 });
  return <input type="checkbox" checked={todo.done} onChange={(event) => toggle.run({ id: todo.id, done: event.target.checked })} />;
}
