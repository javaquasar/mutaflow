// Recipe: optimistic changes to an infinite list (TanStack useInfiniteQuery).
// The cached data is { pages, pageParams }; each change maps over the pages,
// so it shows on whichever page holds the item, and survives the next page
// loading while the change is in flight.
import { createFlow } from "mutaflow";
import { createQueryCacheStore, queryTarget, type QueryClientLike } from "mutaflow/query";

export type Todo = { id: string; title: string };
export type Page = { items: Todo[]; nextCursor?: string };
export type Infinite = { pages: Page[]; pageParams: unknown[] };

export const todosKey = ["todos", "infinite"] as const;

/** Applies `change` to the items of every page; leaves the cache alone while nothing is loaded. */
export function mapItems(data: Infinite | undefined, change: (items: Todo[], pageIndex: number) => Todo[]): Infinite | undefined {
  return data && { ...data, pages: data.pages.map((page, index) => ({ ...page, items: change(page.items, index) })) };
}

export function createInfiniteTodoFlows(
  queryClient: QueryClientLike,
  api: {
    rename(input: { id: string; title: string }): Promise<Todo>;
    create(input: { id: string; title: string }): Promise<Todo>;
    remove(input: { id: string }): Promise<void>;
  },
) {
  const store = createQueryCacheStore(queryClient);
  const target = queryTarget(todosKey);

  const renameTodo = createFlow({
    name: "renameTodo",
    action: api.rename,
    optimistic: {
      target,
      apply: (data: Infinite | undefined, input: { id: string; title: string }) =>
        mapItems(data, (items) => items.map((todo) => (todo.id === input.id ? { ...todo, title: input.title } : todo))),
    },
  });

  const createTodo = createFlow({
    name: "createTodo",
    action: api.create,
    // New items go to the top of the first page.
    optimistic: {
      target,
      apply: (data: Infinite | undefined, input: { id: string; title: string }) =>
        mapItems(data, (items, index) => (index === 0 ? [{ id: input.id, title: input.title }, ...items] : items)),
    },
  });

  const deleteTodo = createFlow({
    name: "deleteTodo",
    action: api.remove,
    optimistic: {
      target,
      apply: (data: Infinite | undefined, input: { id: string }) => mapItems(data, (items) => items.filter((todo) => todo.id !== input.id)),
    },
  });

  return { store, renameTodo, createTodo, deleteTodo };
}
