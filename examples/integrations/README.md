# Integration Examples

Source files that show Mutaflow with the libraries and runtimes an app may already use. They are type checked against the package sources in CI (`npm run typecheck:examples`); the behavior they show is tested in `tests/`.

| File | Shows | Tested in |
|---|---|---|
| [src/tanstack-query.tsx](src/tanstack-query.tsx) | Flows over the TanStack Query cache: `createQueryCacheStore`, `queryTarget`, `invalidateQueriesOnSuccess` | `tests/query-adapters.test.mjs` |
| [src/devtools.tsx](src/devtools.tsx) | The floating devtools with faults and the outbox: `MutaflowDevtools` | `tests/devtools-overlay.test.mjs` |
| [src/realtime-serverless.ts](src/realtime-serverless.ts) | Realtime on serverless: polling a Postgres log, Pusher, LISTEN/NOTIFY | `tests/realtime-serverless.test.mjs` |
| [src/recipes/](src/recipes) | Recipes: file upload, infinite list, autosave, payment ([docs/recipes](../../docs/recipes)) | `tests/recipes.test.mjs` |
| [src/recipes/forms/](src/recipes/forms) | Recipes: react-hook-form and TanStack Form submitting through a flow ([docs/recipes/form-libraries.md](../../docs/recipes/form-libraries.md)) | `tests/form-recipes.test.mjs` |
| [src/migrate/](src/migrate) | From TanStack `useMutation` and from next-safe-action ([docs/migration](../../docs/migration)) | `tests/recipes.test.mjs` |
| [../react-native](../react-native) | React Native / Expo: AsyncStorage or MMKV outbox, NetInfo and AppState flushing, against the real packages | `tests/react-native.test.mjs`, `examples/react-native/test` |
| [src/postgres.ts](src/postgres.ts) | Idempotency, rate limits and sagas in Postgres: `mutaflow/postgres` | `tests/postgres.test.mjs` |
| [src/swr.tsx](src/swr.tsx) | Flows over the SWR cache: `createSwrStore`, `useSwrStore`, `revalidateOnSuccess` | `tests/query-adapters.test.mjs` |
