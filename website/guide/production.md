# Production Checklist

What to check before a mutation goes to real users. Each item links to the page that explains it.

## Every mutation

- [ ] **A stable name.** `defineMutation({ name })`, or `name` on `createFlow`. The outbox, tabs, recordings and idempotency keys find mutations by it. The [`flow-name`](/packages/eslint-plugin#flow-name) lint rule checks it.
- [ ] **A contract on the server action.** Export `createMutationAction(...)` from `"use server"` modules, never a bare function: validation, guards and cache invalidation live there. Rule: [`server-action-contract`](/packages/eslint-plugin#server-action-contract).
- [ ] **Safe to retry.** `idempotency: { store }` with a shared store (`createRedisIdempotencyStore`) when the server has more than one instance, or a `precondition` on the record's version. Rule: [`idempotent-writes`](/packages/eslint-plugin#idempotent-writes). See [Idempotent Retries](/features/idempotency).
- [ ] **Tags from the registry.** `tags.todos.byId(id)` on both sides, `cacheTags(...)` on reads. Rule: [`no-string-tags`](/packages/eslint-plugin#no-string-tags).
- [ ] **A concurrency mode that fits.** `"drop"` for payments, `"latest"` with a key for edits and toggles, `"queue"` for ordered writes, `coalesce` for autosave. See [Concurrent Runs](/features/concurrency).

## The server

- [ ] **Only the fields the client needs.** `output` in `defineMutation`, when a handler returns a database row: [What the server sends back](/features/mutations#what-the-server-sends-back).
- [ ] **Authorization** with `authorize` on the action, after validation: return `false` or your own `actionFailure`. See [Server Guards](/features/server-guards).
- [ ] **Rate limits** on mutations that cost money or send messages: `rateLimit` with `createRedisRateLimiter`.
- [ ] **An audit log** for mutations that matter to compliance: `audit: { write, input }`. Input is left out unless you pick fields.
- [ ] **Errors stay on the server.** Throw for bugs (the client gets a generic failure), return `actionFailure(...)` for answers the user should see. Saga step errors become `saga_failed`.
- [ ] **Multi-step writes** (charge, then confirm) as a [saga](/features/sagas) with compensations and progress kept per mutation id.

## The client

- [ ] **Offline**: an [outbox](/features/outbox) with IndexedDB storage for forms users must not lose; `useOutbox` to show what is not saved yet.
- [ ] **Several tabs**: [`createTabSync`](/features/tabs), and `tabs: true` on concurrency modes that must hold across tabs.
- [ ] **Conflicts**: `version` on the mutation and a UI for `getConflict(error)`; [`mutation.merge`](/features/conflicts) when fields can be merged.
- [ ] **Other users**: [realtime invalidations](/features/realtime) when several people edit the same data.

## Observability

- [ ] **Traces**: `createOpenTelemetrySink` on the event store, `tracer` (and `continueTrace` where you trust client trace context) on the action: one trace per mutation, browser to database.
- [ ] **Errors**: `createSentrySink` for breadcrumbs and failed runs, without input.
- [ ] **Devtools** in development, with [fault injection](/features/fault-injection) to see slow, offline, failing and conflicting answers before users do.

## Tests and CI

- [ ] **Contract coverage**: [`mutaflow-contracts`](/packages/testkit#contract-matrix-in-ci) in CI fails when a read is never refreshed or a tag reaches no read.
- [ ] **Races**: a [`fuzzRaces`](/packages/testkit#fuzzing-races) test per screen with concurrent edits, with an invariant such as "the screen ends with what the server has".
- [ ] **Recorded bugs**: a race exported from devtools becomes a [`replayRecording`](/features/record-replay) test that stays.
- [ ] **Idempotency store**: a custom store passes [`idempotencyStoreConformance`](/packages/testkit#checking-an-idempotency-store).
