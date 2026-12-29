# Roadmap

Where Mutaflow goes next. 1.0 is out, and everything planned up to it has shipped (see [Done](#done)). The stable APIs and wire protocol version 1 are frozen under the rules in [STABILITY.md](STABILITY.md): they break only in a major release.

## After 1.0

- **React Native on a device.** `mutaflow/react-native` is checked against the real packages' types and test mocks, not run on a device or in Expo Go. An Expo example app, run on a phone and in CI with an emulator, would let it become stable.
- **Experimental entry points to stable**, one by one, as they get used in real apps: `mutaflow/realtime` (with the Postgres transport and log), `query`, `swr`, `react-native`, `@mutaflow/eslint-plugin`, and the single export `createActionClient` (`mutaflow/next/server`). Each becomes stable in a minor release; nothing waits for them.
- **What users ask for.** Open an issue: a real case moves an idea up this list.

## Done

| Release | What shipped |
|---|---|
| 0.4 | Concurrency per mutation key (`parallel`, `queue`, `drop`, `latest`), idempotent retries with a mutation id, undo window, `useMutationState`, one trace from the browser to the server |
| 0.5 | Redis idempotency store, public API reports checked in CI |
| 0.6 | Offline outbox, tab sync, conflicts and three-way merge, optimistic layers, temporary ids, coalescing and batching, server guards, sagas, realtime invalidation over SSE, fault injection, record and replay, cache coverage, the ESLint plugin, the documentation site and its live demo |
| 0.7 | Queued changes stay on screen, TanStack Query and SWR stores, Postgres stores, realtime on serverless hosts, React Native, the devtools overlay, recipes and migration guides, stability tiers, deprecations and protocol version 1, bundle budgets |
| 0.8 | `defineMutation` stable, the API review for 1.0, Node.js 24 |
| 1.0 | The deprecated APIs removed; run callbacks, typed server context, forms before JavaScript, typed failure codes, `handleError`, `getFormErrors`, `waitOnRateLimit`, `after`, the action client; the stable APIs and protocol version 1 frozen |
| 1.1 | `mutationId` in the run result, `invalidateOnFailure` |
| 1.2 | `refresh`, for frameworks whose page data comes from loaders; example apps for React Router and TanStack Start |
| 1.3 | `output`, the schema of what a server action may send back; a new app in one command |
| 1.4 | fixes for `mutaflow/postgres`, `mutaflow/saga` and the outbox from an app on several servers; `hub.position()` and `since` in realtime |
| 1.5 | `mutaflow/saga` and the stores of `mutaflow/postgres` are stable; `since` for WebSockets, Pusher and Ably |
| 1.6 | the outbox on a shared browser and across deployments: `owner`, `version` and `upgrade`, `onFailure` |
| 1.7 | a change is saved also when the user leaves the page right after it; an undo window does not hold a navigation back |
| 1.8 | one optimistic change on several resources: `optimistic.also`, and `queriesTarget` for every query under a key |
| 1.9 | settings for the whole app in one place: `<MutaflowProvider>`; `llms.txt` for AI assistants |

The [changelog](../CHANGELOG.md) has the details of each release.
