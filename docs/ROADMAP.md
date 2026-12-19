# Roadmap

Where Mutaflow goes next. Everything this page planned up to 1.0 has shipped (see [Done](#done)); what is left is what comes after it.

## Toward 1.0

1.0 freezes the stable APIs and wire protocol version 1 under the rules in [STABILITY.md](STABILITY.md): after it, a stable API breaks only in a major release. So whatever should change before that has to change in 0.8.

### 0.8: the last breaking minor before 1.0 (released)

- **Stabilize `defineMutation`.** It has been experimental since 0.3 and has had no breaking change since 0.4 (three minor releases). It and `Mutation` become stable, together with `createMutationAction` and `createMutationHandler`, which take it.
- **Review the public API** ([API-REVIEW-1.0.md](API-REVIEW-1.0.md), all eight proposals accepted and done): internals exported by accident, two names for one thing, options that only mutaflow's own modules pass. Each accepted change is a deprecation in 0.8 (`@deprecated since 0.8: use ...`, checked by `npm run api:check`), so apps get one release to move, and a removal in 1.0.
- **Node.js 24 or later** (`engines.node`): the active LTS line. Node 20 reached its end of life in April 2026, and Node 22 gets only maintenance fixes. After 1.0, raising the minimum Node version takes a major release.

### 1.0.0-rc (rc.0 to rc.12, released)

- Published under the `next` dist-tag, with the deprecated APIs removed.
- Tried in real apps (the examples, and apps of early users) for a few weeks; 1.0.0 followed when nothing in the stable API needed to change.

### 1.0 (released)

- The stable APIs and `PROTOCOL_VERSION` 1 are frozen.
- The experimental entry points stay experimental where they have not been used in real apps yet: `mutaflow/realtime`, `saga`, `query`, `swr`, `postgres`, `react-native` and `@mutaflow/eslint-plugin`. Nothing waits for them; each becomes stable in a minor release after 1.0 once it has. So does the single export `createActionClient` (`mutaflow/next/server`), added in rc.7.

## After 1.0

- **React Native on a device.** `mutaflow/react-native` is checked against the real packages' types and test mocks, not run on a device or in Expo Go. An Expo example app, run on a phone and in CI with an emulator, would let it become stable.
- **Experimental entry points to stable**, one by one, as they get used.

## Done

| Release | What shipped |
|---|---|
| 0.4 | Concurrency per mutation key (`parallel`, `queue`, `drop`, `latest`), idempotent retries with a mutation id, undo window, `useMutationState`, one trace from the browser to the server |
| 0.5 | Redis idempotency store, public API reports checked in CI |
| 0.6 | Offline outbox, tab sync, conflicts and three-way merge, optimistic layers, temporary ids, coalescing and batching, server guards, sagas, realtime invalidation over SSE, fault injection, record and replay, cache coverage, the ESLint plugin, the documentation site and its live demo |
| 0.7 | Queued changes stay on screen, TanStack Query and SWR stores, Postgres stores, realtime on serverless hosts, React Native, the devtools overlay, recipes and migration guides, stability tiers, deprecations and protocol version 1, bundle budgets |
| 0.8 | `defineMutation` stable, the API review for 1.0, Node.js 24 |
| 1.0 | The deprecated APIs removed; run callbacks, typed server context, forms before JavaScript, typed failure codes, `handleError`, `getFormErrors`, `waitOnRateLimit`, `after`, the action client; the stable APIs and protocol version 1 frozen |

The [changelog](../CHANGELOG.md) has the details of each release.
