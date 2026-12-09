# Integration Examples

Source files that show Mutaflow with the libraries and runtimes an app may already use. They are type checked against the package sources in CI (`npm run typecheck:examples`); the behavior they show is tested in `tests/`.

| File | Shows | Tested in |
|---|---|---|
| [src/tanstack-query.tsx](src/tanstack-query.tsx) | Flows over the TanStack Query cache: `createQueryCacheStore`, `queryTarget`, `invalidateQueriesOnSuccess` | `tests/query-adapters.test.mjs` |
| [src/postgres.ts](src/postgres.ts) | Idempotency, rate limits and sagas in Postgres: `mutaflow/postgres` | `tests/postgres.test.mjs` |
| [src/swr.tsx](src/swr.tsx) | Flows over the SWR cache: `createSwrStore`, `useSwrStore`, `revalidateOnSuccess` | `tests/query-adapters.test.mjs` |
