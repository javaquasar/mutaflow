# Introduction

**Mutations that survive real users.** Mutaflow is a library for the part of a mutation that starts after the request is sent. A Server Action (or an HTTP endpoint) changes data on the server; Mutaflow describes everything around that change on the client and the server:

- what the screen shows while the request is in flight, and how it goes back when the request fails;
- what happens when the user clicks twice, edits while a save is running, or opens a second tab;
- what is retried, what is queued while offline, and how the server makes sure a retry does not apply a change twice;
- which cached data is refreshed afterwards, for this user and for everyone else;
- how all of this is tested, recorded, replayed and debugged.

## The problem

A Server Action is easy to call. A mutation that behaves well under real conditions is not. The usual code base ends up with the same concerns spread across components, actions and helpers:

| Concern | Typical hand-written glue | In Mutaflow |
|---|---|---|
| Optimistic UI | `useOptimistic` per component, manual rollback | `optimistic` on the flow, layered in a store |
| Double clicks, autosave | `disabled` flags, debounce timers | `concurrency: "drop" \| "latest" \| "queue"`, `coalesce` |
| Retries after a lost answer | none, or duplicates on the server | mutation ids + `idempotency` on the action |
| Offline | none | `createMutationOutbox` |
| Stale edits | last write wins | `version`, `precondition`, `mutation.merge` |
| Cache refresh | `revalidateTag("...")` strings in every action | one contract, tags from a registry, checked in CI |
| Other users' screens | polling or a reload | `mutaflow/realtime` over Server-Sent Events |
| Debugging a race | logs, guesswork | event log, devtools, recordings, `replayRecording`, `fuzzRaces` |

## Why Mutaflow

- **One definition, both sides.** The name, input schema and cache contract of a mutation live in one place (`defineMutation`). The server action applies them, and the client reports them. Lint rules and a CLI catch drift in CI.
- **Correct when users are not careful.** Each case in the table above is an option on the flow or the action, and the [live demo](/demo) lets you trigger every one of them.
- **Optimistic UI that never lies.** Each run's update is a layer of its own, so a failure removes only that run's change and fresh server data does not wipe out the runs still in flight.
- **Cache refresh you can check.** Reads and mutations use the same tag registry, and a test fails when a read is never refreshed.
- **Every run, visible and replayable.**
  - Devtools, OpenTelemetry and Sentry are fed from one event log.
  - A race recorded in the browser can be replayed as a test.
  - Faults can be injected on purpose.
- **Fits the stack you have.**
  - Mutaflow works with Server Actions, next-safe-action, React Router 7, TanStack Start and React Native, and next to TanStack Query or SWR.
  - You can adopt it one mutation at a time.
  - `createFlow` and `runFlow` are 5.7 kB gzip.
- **Built to be relied on.** From 1.0 the stable API follows semantic versioning and a [deprecation policy](/migration/stability), and packages are published from CI with npm provenance.

## When to use it

| Your app | Mutaflow? |
|---|---|
| Many mutations, optimistic UI, users who should not lose work | Yes: this is what it is for |
| Two people may edit the same record | Yes: versions, conflicts and merging |
| Used on phones or poor networks | Yes: retries, the offline outbox, React Native |
| Buttons that must happen once (payments, orders) | Yes: `drop` concurrency and idempotency by mutation id |
| A form that posts and reloads the page | No: a plain Server Action is enough |
| You need a cache for reads | Keep TanStack Query or SWR; Mutaflow writes its optimistic updates into their caches |

## The pieces

- **Flow** (`createFlow`, or `defineMutation(...).client(action)`): the client side of one mutation — its action, optimistic update, reconcile, concurrency mode, retries and hooks.
- **Run** (`runFlow`, `useFlow`, `useOptimisticFlow`, `useFlowForm`): one execution of a flow with one input. Every run has a `flowId` (this run) and a `mutationId` (the change it sends; the same for its retries).
- **Contract** (`defineFlowContract`, `defineMutation`): what a successful mutation invalidates and how consistent the next read must be. The server applies it; the client reports it.
- **Server action wrapper** (`createMutationAction`, `withFlowContract`, `createMutationHandler`): validation, guards, idempotency, preconditions and the contract around your handler.
- **Event store** (`createMutationEventStore`): every step of every run, for `useMutationState`, devtools, OpenTelemetry, Sentry and recordings.
- **Resource store** (`createResourceStore`): client state with optimistic layers, when the data lives on the client rather than in Server Components.

## Packages

| Package | What it is for |
|---|---|
| `mutaflow` | The runtime: flows, runs, stores, contracts, React hooks (`mutaflow/react`), Next.js helpers (`mutaflow/next`, `mutaflow/next/server`), HTTP (`mutaflow/http`), outbox, tabs, sagas, realtime, Redis, OpenTelemetry and Sentry sinks |
| `@mutaflow/devtools` | Timeline, inspector, fault injection and time travel panels |
| `@mutaflow/testkit` | Test helpers, contract coverage, replay, race fuzzing and the `mutaflow-contracts` CLI |
| `@mutaflow/eslint-plugin` | Lint rules for contracts, idempotent writes, registry tags and stable flow names |

Continue with [the tutorial](./tutorial), a working form in 10 minutes, or [Getting Started](./getting-started), or read [How a Run Works](./lifecycle) to see what happens between the click and the refreshed page.
