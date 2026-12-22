# TanStack Start App Example

The app of [react-router-app](../react-router-app/README.md) on TanStack Start: mutaflow over plain HTTP with `mutaflow/http`. No Next.js and no Server Actions.

## What it shows

- The mutations are defined once with `defineMutation`, in [src/lib/todos.mutation.ts](src/lib/todos.mutation.ts).
- Each one is answered by a server route with `createMutationHandler`, e.g. [src/routes/api/todos/rename.ts](src/routes/api/todos/rename.ts), and called by a flow with `createHttpAction`, in [src/lib/flows.ts](src/lib/flows.ts).
- The page, [src/routes/index.tsx](src/routes/index.tsx), shows the optimistic updates over its loader data. `refresh` runs the loader again after each mutation, and the update stays on screen until the new data is there.
- The form works without JavaScript: until the page is hydrated, it posts to the page's own `POST` handler, which hands a failure to the loader.
- Checkboxes with `latest`, renames with conflicts, an offline outbox and retries that save once, as in the React Router app.

Two things differ from React Router:

- `refresh` is `router.invalidate({ sync: true })`. Without `sync`, the promise resolves before the loader has run, and a checkbox flips back until it has.
- TanStack Router shows new loader data at once, a moment before React drops the optimistic update. So the `apply` that adds a todo skips one the list already has.

The todos and the mutation ids are kept in memory, for one server process. A real app uses its database, and `mutaflow/redis` or `mutaflow/postgres` for the ids.

## Run it

The example uses the package of this repository, so build that first, from the repository root:

```sh
npm ci
npm run build --workspace mutaflow
cd examples/tanstack-start-app
npm ci
npm run dev
```

The end-to-end tests run against the production build, served by `srvx`:

```sh
npm run build
npx playwright install chromium
npm run test:e2e
```
