# Recipe: One Change, Several Queries

A todo is on the list, on the list under each filter, on its own page, and in a counter. With TanStack Query these are separate queries. Ticking the todo should change all of them at once, and a refused change should disappear from all of them.

```ts
const setDone = createFlow({
  name: "setDone",
  action: api.setDone,
  optimistic: {
    // Every query whose key starts with ["todos", "list"].
    target: queriesTarget<Todo[]>(["todos", "list"]),
    apply: (todos, input: { id: string; done: boolean }, target) => {
      const filter = (target && (queryKeyOf(target)[2] as Filter | undefined)) || {}; // ["todos", "list", { done: false }]
      return todos
        .map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo))
        .filter((todo) => todo.id !== input.id || matches(todo, filter));
    },
    // And the queries that hold something else.
    also: (input) => [
      optimistic.patch(queryTarget<Todo>(["todos", "item", input.id]), (todo) => ({ ...todo, done: input.done })),
      optimistic.patch(queryTarget<number>(["todos", "open-count"]), (count) => count + (input.done ? -1 : 1)),
    ],
  },
  invalidate: [{ kind: "tag", value: "todos" }],
});
```

- **Give lists a key of their own**, such as `["todos", "list", filter]`. `queriesTarget(["todos"])` would also match the page of an item, and `apply` would get one todo instead of a list.
- **A list opened while the change is on its way** shows it too, from the first data it gets.
- **A list the todo should appear in** is the one thing `apply` cannot do from the list alone: "Done" does not have the todo that was just ticked. It shows up with the refetch that `invalidate` starts. If your input carries the whole todo, `apply` can add it.
- **Queries that are not loaded** are left alone.

The full example is [examples/integrations/src/recipes/several-queries.ts](../../examples/integrations/src/recipes/several-queries.ts); `tests/recipes.test.mjs` runs it.
