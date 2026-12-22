# React Router App Example

Mutaflow in a React Router 7 app (framework mode), over plain HTTP with `mutaflow/http`. No Next.js and no Server Actions.

## What it shows

- The mutations are defined once with `defineMutation`, in [app/lib/todos.mutation.ts](app/lib/todos.mutation.ts).
- Each one is answered by a resource route with `createMutationHandler`, e.g. [app/routes/api.todos.rename.ts](app/routes/api.todos.rename.ts), and called by a flow with `createHttpAction`, in [app/lib/flows.ts](app/lib/flows.ts).
- The page, [app/routes/home.tsx](app/routes/home.tsx), shows the optimistic updates over its loader data. `refresh: revalidate` runs the loader again after each mutation, and the update stays on screen until the new data is there.
- The form works without JavaScript: until the page is hydrated, it posts to the page's own `action`.
- Four quick clicks on a checkbox send two calls (`latest`).
- A rename carries the version of the todo. If someone else renamed it, the page offers to keep yours.
- A rename made offline waits in IndexedDB, also across a reload, and is sent when the connection is back.
- A retry after a lost answer has the same mutation id, so the server saves the change once.

The todos and the mutation ids are kept in memory, for one server process. A real app uses its database, and `mutaflow/redis` or `mutaflow/postgres` for the ids.

## Run it

The example uses the package of this repository, so build that first, from the repository root:

```sh
npm ci
npm run build --workspace mutaflow
cd examples/react-router-app
npm ci
npm run dev
```

The end-to-end tests run against the production build:

```sh
npm run build
npx playwright install chromium
npm run test:e2e
```

To see what `refresh` is for, replace it with `onSuccess: () => refresh()` in `home.tsx` and click a checkbox: it flips back for as long as the loader takes.

The same code passes these tests with React Router 8; its `react-router` and `@react-router/*` packages are the only change.
