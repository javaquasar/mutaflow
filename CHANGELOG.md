# Changelog

All notable changes to this project will be documented in this file.

## Unreleased

Runtime correctness fixes.

### Fixed

- `npm test` now also runs `tests/core.test.mjs` and `tests/next.test.mjs`. They were written for `node:test` but never ran, locally or in CI.
- `runFlow` no longer re-runs the action or rolls back optimistic state when a post-success step (`invalidate`, `consistency`, `redirect`, `reconcile`, `onSuccess`, `afterSuccess`) throws. Only the action and its middleware are retried. The run settles with `status: "error"` and keeps `data`, because the server-side mutation already happened.
- `runFlow` no longer rejects when `beforeRun` or `optimistic.apply` throws: the run settles as an error without calling the action, and `onError`, `afterError` and `onSettled` still run.
- Errors thrown by `onError`, `afterError`, `onSettled`, or `optimistic.rollback` no longer skip the remaining hooks or reject `runFlow`. They are collected in `result.hookErrors`.
- An action that rejects with a falsy value (`throw undefined`) is now reported as an error instead of a success.
- `runFlow` removes its `abort` listener from the caller-provided `signal` when it settles.
- `useFlow` always clears `pending` for a finished run, aborts in-flight runs on unmount and on `reset()`, ignores results of runs started before `reset()`, shows the `optimistic` stage while an optimistic update is applied, and `cancel()` without arguments targets the latest run.
- `tags` and `paths` builders are no longer thenable (`await tags.todos` used to hang) and serialize to `{ kind, value }` with `JSON.stringify`.
- `createServerActionAdapter` now calls the action as `action(input)`. It used to forward `{ flowId, attempt, signal }` as a second argument to every Server Action. A Next.js 15.5 run did not fail with it, but the `AbortSignal` cannot be used on the server, so forwarding it was misleading.

### Added

- `createFlow({ name })` sets a stable flow name for events, devtools, OpenTelemetry spans and Sentry tags. It takes precedence over the adapter name and the action function name, which minifiers can rename in production builds. The examples set it.
- A failure protocol for Server Actions, because Next.js hides the message of thrown errors in production:
  - A Server Action returns `actionFailure({ code, message, fieldErrors, formErrors })`, a plain serializable object whose field names are typed from the input.
  - Or it throws `FlowActionError` inside `withActionFailures` or `withFlowContract`, which return it as a failure.
  - On the client, `runFlow` turns a returned failure into a `FlowActionError` for any action or adapter. The run settles as an error, rolls back, and is not retried.
  - The flow result type excludes `ActionFailure`.
  - `useFlowForm` maps the failure to `fieldErrors` / `formErrors`.
  - `unwrapActionResult`, `isActionFailure`, `isFlowActionError` and the `ActionFailure` / `ActionResult` types are exported.
- `examples/next-app` returns a field error for a duplicate title. In a production build (`next start`), the message reaches the form and nothing is invalidated.
- `useFlowForm(flow, { parse, state, mapError })` in `mutaflow/react` runs a flow from `<form action>` through React `useActionState`. It covers four things:
  - Client validation: when `parse` throws `FlowFormValidationError`, the flow does not run and `fieldErrors` / `formErrors` are set.
  - Server validation: next-safe-action validation errors, flattened or formatted, map to the same fields.
  - `values` keeps the submitted text across React's automatic form reset.
  - Optimistic updates work on top of `state`.

  Field names, values and the result are typed from the flow.
- `formParser(schema)` builds a typed `parse` from any Standard Schema (zod, valibot, arktype) without depending on one. Issues are grouped by field. `formDataToObject`, `FlowFormValidationError`, `isFlowFormValidationError` and `issuesToFormErrors` are exported from `mutaflow`.
- `examples/next-app` submits its form through `useFlowForm` and shows a field error for an empty title.
- Event sinks: `createMutationEventStore({ sinks, onSinkError })` forwards every event to sinks as it is emitted. A sink that throws does not affect the flow.
- `mutaflow/otel`: `createOpenTelemetrySink({ tracer })` records each flow run as one span. Intermediate events become span events, and the span carries status, attempts, duration, invalidations and consistency. A failed run gets the error status and the recorded exception.
- `mutaflow/sentry`: `createSentrySink({ sentry })` adds a breadcrumb per event and captures `flow:error` as a Sentry issue tagged with the flow name and stage. Cancellations are not captured.
- Neither sink depends on its SDK: both accept objects shaped like the OpenTelemetry `Tracer` or the Sentry SDK. Type tests check them against `@opentelemetry/api` and `@sentry/core`. Neither sink sends `input` or `result`.
- `serializeMutationEvent(event, { includeInput, includeResult, includeStack })` returns a JSON-safe event. It keeps error name, message, stack, cause and own fields, and replaces circular references.
- `MutationEvent.durationMs` on `flow:success`, `flow:error` and `flow:cancelled`.
- `@mutaflow/devtools` shows run duration and has "Export log" (a JSON download) and "Clear" buttons. `serializeEventLog(events)` is exported.
- Typed resources: `defineResource<Todo[]>("todos:list")` returns a `ResourceKey<Todo[]>`, which is the same string at runtime. The value type flows into `store.get/set/update/register`, `useResource`, `optimistic.insert/update/remove/replace` (the item type comes from the target), `optimistic` and `reconcile` callbacks (`current` is `Todo[]` instead of `unknown`), testkit `getResource`/`expectResource`/`expectReconciled`, and `useOptimisticFlow`, which rejects state that does not match the flow. Plain string keys keep working.
- `createFlow`, `FlowConfig`, `FlowDefinition` and `createNextSafeActionFlow` take optional state type parameters that are inferred from typed targets.
- `target` is optional in the `optimistic.*` helpers: `useOptimisticFlow` does not need it.
- Type-level tests in `tests/types` run as part of `npm run typecheck` and also typecheck `examples/basic`, which was never compiled before.
- `useOptimisticFlow(flow, state, options)` in `mutaflow/react` runs a flow on top of React `useOptimistic` and transitions. It takes data from a Server Component as the source of truth and returns `state` with the in-flight optimistic updates applied. React discards optimistic state when the run ends, so there is no client store to hydrate and no `rollback` or `reconcile` to write. `flow.config.optimistic.apply` is reused as the reducer, and events, devtools and testkit keep working.
- `FlowRunOptions.applyOptimistic` lets the caller own optimistic state. `runFlow` calls it instead of writing to the resource store and still emits `flow:optimistic-applied` and `flow:rolled-back`.
- `examples/next-app` uses `useOptimisticFlow` instead of a resource store and `StoreHydrator`. The previous setup never refreshed the store after revalidation. Its in-memory data now lives on `globalThis`, because Next.js loaded `lib/data.ts` separately for the page and the server action, so the page never saw new todos.
- Flow contracts: declare `invalidate` / `consistency` once with `defineFlowContract` in a module shared by server and client. `withFlowContract(contract, action, bindings)` (and `createNextServerHelpers(...).withContract`) from `mutaflow/next/server` applies the contract on the server after the action succeeds. The client flow spreads the same contract into `createFlow`, so events and devtools report exactly what the server invalidated. `resolveFlowContract` is the shared resolver used by both sides.
- `tags` / `paths` builders are now typed recursively (`tags.todos.byId(id)` no longer errors with `'tags.todos' is of type 'unknown'`).
- `examples/next-app` uses a flow contract. It also typechecks and builds again on Next.js 15: `updateTag` exists only in Next.js 16. The example also fixes a drift where the server invalidated `/todos/<id>` while the client reported `/todos/byId/<id>`.
- `FlowRunResult.status` (`"success" | "error" | "cancelled"`), `FlowRunResult.rolledBack`, and `FlowRunResult.hookErrors`.
- `createServerActionAdapter(action, { forwardContext: true })` forwards the serializable `{ flowId, attempt }` context. `name` can also be set through the options.

### Changed

- `withFlowContract` returns `TResult | ActionFailure<TInput>`. It returns a thrown `FlowActionError` as a failure and skips invalidation when the action fails.
- The Sentry sink no longer creates issues for `FlowActionError` (expected failures) by default. They still get a breadcrumb, and `captureError: true` captures them.
- `resolveFlowAction` and `FlowConfig.action` allow the action to resolve to an `ActionFailure`.
- `createMutationEventStore()` keeps only the latest 1000 events (`limit`). It used to grow without bound for the life of the page. `limit: 0` keeps none and only forwards events to sinks.
- The devtools event inspector serializes errors with `serializeMutationEvent`. They used to show as `{}`.

- Callbacks in `optimistic` and `reconcile` configs without a typed target now receive `current: any` instead of `unknown`. This lets typed and untyped flows be passed to the same APIs.
- The `optimistic.*` helpers return `OptimisticPatch`, an optimistic config without `onSuccess`, so explicit helper type arguments no longer turn the flow result into `unknown`. Their `TResult` type parameter is unused.
- The `flow:error` event stage is now `"rolled_back"` only when optimistic state was actually rolled back. Previously it was `"rolled_back"` whenever the flow had an `optimistic` config.
- `@mutaflow/testkit` `expectRollback` and `expectReconciled` check `result.status`.

## 0.1.2

Documentation and consumer-demo polish across the Mutaflow ecosystem.

- Added the English concepts guide with Mermaid diagrams for mutation lifecycle, optimistic updates, Next cache integration, devtools, and testkit.
- Added the published Next.js consumer demo that installs `mutaflow` and `@mutaflow/devtools` from npm.
- Aligned package versions across `mutaflow`, `@mutaflow/devtools`, and `@mutaflow/testkit` to `0.1.2`.
- Updated companion package peer ranges to target `mutaflow@^0.1.2`.
- Updated npm-facing package docs to point at the new concepts guide and published consumer demo.

## 0.1.1

Packaging and release polish for the Mutaflow ecosystem.

- Normalized npm repository metadata to the `git+https` format expected by the npm registry.
- Updated the main package README to use absolute GitHub asset URLs so visuals render correctly outside the monorepo.
- Aligned `@mutaflow/devtools` and `@mutaflow/testkit` to version `0.1.1`.
- Updated companion package peer ranges to target `mutaflow@^0.1.1`.
- Prepared the packages for follow-up publishes from the `mutaflow` account.

## 0.1.0

First public early-adopter release.

### Core Runtime

- Added `createFlow`, `runFlow`, and `useFlow` as the core mutation orchestration primitives.
- Added optimistic helpers for `insert`, `update`, `remove`, and `replace`.
- Added optimistic resource stores and mutation event stores.
- Added rollback, reconcile, retries, cancellation, flow ids, and concurrent mutation handling.
- Added lifecycle hooks and middleware: `beforeRun`, `afterSuccess`, `afterError`, `onSettled`, and `middleware`.

### Next Integrations

- Added `mutaflow/next` tag and path builders.
- Added typed invalidation registries via `createInvalidationRegistry`, `defineTags`, and `definePaths`.
- Added consistency presets for read-your-own-writes behavior.
- Added `mutaflow/next/server` helpers for `revalidateTag`, `updateTag`, and `revalidatePath` integration.
- Added `mutaflow/next-safe-action` helper API and adapters.

### Ecosystem Packages

- Added `@mutaflow/devtools` with summary cards, grouped flows, filters, consistency visibility, invalidation visibility, and event inspection.
- Added `@mutaflow/testkit` with flow recording, event/resource assertions, invalidation checks, consistency checks, and summary assertions.

### Examples And Docs

- Added a basic example documenting API direction.
- Added a full Next App Router example with real server actions.
- Brought README content closer to release-ready landing page quality.
- Added release and versioning guidance for first public publish.
