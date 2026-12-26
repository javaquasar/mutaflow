# TanStack Query App Example

One shopping list, twice on a page: on the left the changes go through mutaflow, on the right through `useMutation`. Both lists are read with `useQuery`, from the same API, so you can see what mutaflow adds to an app that already uses TanStack Query.

It is a Vite app without a framework. The API is a small [Hono](https://hono.dev) app that runs inside Vite.

## What to try

| Press | mutaflow | `useMutation` |
|---|---|---|
| **Tick two, the first is refused** | only the refused tick goes away | the second tick goes away too, and comes back about a second later: restoring the snapshot undid it |
| **Add bread, lose the answer** | the retry carries the same mutation id, so bread is added once | the retry is a new request, so bread is added twice |
| **Offline**, change something, reload, go back online | the changes wait in IndexedDB, show over the list when it loads, and are sent | the changes are gone |

The right half is not a straw man. It is the optimistic update of the TanStack Query guide (cancel, snapshot, set, restore on error, refetch), with one retry like the left half. You can write the missing parts yourself:

- for the first row, keep each pending change apart, for example with `useMutationState`, instead of one snapshot of the list;
- for the second, make an id per change in the browser, send it with every retry, and have the server remember it;
- for the third, persist the mutations with `persistQueryClient` and `setMutationDefaults`, and resume them after a reload. They then need the id of the second row as well.

Mutaflow is these parts, tested together. If your app has none of these problems, `useMutation` is enough.

## Where to look

- [src/lib/items.mutation.ts](src/lib/items.mutation.ts): the two mutations, defined once for the server and the browser. `invalidate` names the tag `items.mutaflow`, which is the query key `["items", "mutaflow"]`.
- [src/lists/flows.ts](src/lists/flows.ts): the mutaflow half. `createQueryCacheStore(queryClient)` keeps each optimistic update as a layer over the cached data, `invalidateQueriesOnSuccess` refetches after a success, and the outbox keeps what was not sent.
- [src/lists/useMutaflowList.ts](src/lists/useMutaflowList.ts) and [src/lists/usePlainList.ts](src/lists/usePlainList.ts): the hook of each half. They return the same shape, and the page in [src/App.tsx](src/App.tsx) renders both with one component.
- [server/api.ts](server/api.ts): the endpoints of both halves, with the same delays and refusals.
- [src/lib/network.ts](src/lib/network.ts): the trouble on request. Offline here is a switch on the page, so that the page itself can still reload.

The lists and the mutation ids are kept in memory, for one server process. A real app uses its database, and `mutaflow/redis` or `mutaflow/postgres` for the ids.

## Run it

The example uses the package of this repository, so build that first, from the repository root:

```sh
npm ci
npm run build --workspace mutaflow
cd examples/tanstack-query-app
npm ci
npm run dev
```

The end-to-end tests run against the production build. They check both halves, so the table above stays true:

```sh
npm run build
npx playwright install chromium
npm run test:e2e
```
