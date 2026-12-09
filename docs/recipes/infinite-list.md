# Recipe: Infinite List

With TanStack `useInfiniteQuery`, the cached data is `{ pages, pageParams }`. An optimistic change maps over the pages, so it shows on whichever page holds the item. With `createQueryCacheStore` it also survives the next page loading while the change is in flight.

```ts
export function mapItems(data: Infinite | undefined, change: (items: Todo[], pageIndex: number) => Todo[]) {
  return data && { ...data, pages: data.pages.map((page, index) => ({ ...page, items: change(page.items, index) })) };
}

const store = createQueryCacheStore(queryClient);
const target = queryTarget(["todos", "infinite"]);

const renameTodo = createFlow({
  name: "renameTodo",
  action: api.rename,
  optimistic: {
    target,
    apply: (data: Infinite | undefined, input: RenameInput) =>
      mapItems(data, (items) => items.map((todo) => (todo.id === input.id ? { ...todo, title: input.title } : todo))),
  },
});

const createTodo = createFlow({
  name: "createTodo",
  action: api.create,
  optimistic: { target, apply: (data, input) => mapItems(data, (items, index) => (index === 0 ? [input, ...items] : items)) },
});
```

- **`fetchNextPage` during a change:** the new data comes from the server without the change. The store applies the pending change to it again, so the renamed item does not flicker back.
- **A failure** removes only that change, and the pages loaded meanwhile stay.
- **`apply` must handle `undefined`:** the query may not have loaded yet.
- **After success**, invalidate the query (`invalidateQueriesOnSuccess`) to refetch the pages, or set `onSuccess` to put the server's item in place.

The full example is [examples/integrations/src/recipes/infinite-list.ts](../../examples/integrations/src/recipes/infinite-list.ts); `tests/recipes.test.mjs` runs it.
