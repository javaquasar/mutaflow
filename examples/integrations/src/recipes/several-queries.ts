// Recipe: one change that several queries show: the list under every filter,
// the page of the item, and a counter. All of them change at once, and a
// refused change is taken back in all of them.
import { createFlow, optimistic } from "mutaflow";
import { createQueryCacheStore, queriesTarget, queryKeyOf, queryTarget, type QueryClientLike } from "mutaflow/query";

export type Todo = { id: string; title: string; done: boolean };
export type Filter = { done?: boolean };

// Lists, items and the counter each have a key of their own, so that
// `keys.lists` matches only queries that hold a list.
export const keys = {
  lists: ["todos", "list"] as const,
  list: (filter: Filter) => ["todos", "list", filter] as const,
  item: (id: string) => ["todos", "item", id] as const,
  openCount: ["todos", "open-count"] as const,
};

function matches(todo: Todo, filter: Filter) {
  return filter.done === undefined || todo.done === filter.done;
}

export function createTodoFlows(queryClient: QueryClientLike, api: { setDone(input: { id: string; done: boolean }): Promise<Todo> }) {
  const store = createQueryCacheStore(queryClient);

  const setDone = createFlow({
    name: "setDone",
    action: api.setDone,
    optimistic: {
      // Every list in the cache, and those opened while the change is on its way.
      target: queriesTarget<Todo[]>(keys.lists),
      apply: (todos, input: { id: string; done: boolean }, target) => {
        const filter = (target && (queryKeyOf(target)[2] as Filter | undefined)) || {};
        return todos
          .map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo))
          .filter((todo) => todo.id !== input.id || matches(todo, filter));
      },
      also: (input) => [
        optimistic.patch(queryTarget<Todo>(keys.item(input.id)), (todo) => ({ ...todo, done: input.done })),
        optimistic.patch(queryTarget<number>(keys.openCount), (count) => count + (input.done ? -1 : 1)),
      ],
    },
    // The key ["todos"] matches all of them: they are loaded again after a success.
    invalidate: [{ kind: "tag", value: "todos" }],
  });

  return { store, setDone };
}
