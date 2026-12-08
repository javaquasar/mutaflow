# Introduction

Mutaflow is a library for the part of a mutation that starts after the request is sent. A Server Action (or an HTTP endpoint) changes data on the server; Mutaflow describes everything around that change on the client and the server:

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

Continue with [Getting Started](./getting-started), or read [How a Run Works](./lifecycle) to see what happens between the click and the refreshed page.
