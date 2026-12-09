# API review before 1.0

1.0 freezes the stable API ([STABILITY.md](STABILITY.md)), so this is the last chance to fix what we would not design this way again. This page lists proposals from a read of [`api/*.api.md`](../api). **All eight proposals were accepted** and are done for 0.8 (proposal 5 as proposed, not the alternative). What apps change is in [Migrating to 1.0](migration/to-1.0.md).

How an accepted proposal ships:

- **Additive** changes go into 0.8 as they are.
- A **removal or rename** is a deprecation in 0.8 (`@deprecated since 0.8: use ...`, so editors strike it through and the changelog lists it), and the removal happens in 1.0. The old name keeps working for all of 0.8.

The experimental entry points (`mutaflow/realtime`, `saga`, `query`, `swr`, `postgres`, `react-native`, `@mutaflow/eslint-plugin`) are left out: they may still change after 1.0.

## 1. Internals exported from `mutaflow`

These are exports of the root entry point that only mutaflow's own modules use, or nothing uses at all. Once they are stable, they cannot change without a major release.

| Export | Used by | Proposal |
|---|---|---|
| `resolveFlowAction`, `isFlowActionAdapter` | nothing outside the core | Deprecate, remove in 1.0 |
| `getInstalledFaultInjector` | nothing outside the core | Deprecate, remove in 1.0 (`installFaultInjector` stays) |
| `unwrapActionResult` | nothing | Deprecate, remove in 1.0 |
| `deepEqual` | the core (merging); one test | Deprecate, remove in 1.0 |
| `defaultIdRegistry`, and `IdRegistry`'s methods `begin`, `settle`, `fail`, `queue`, `references`, `rewrite`, `rewriteKnown` | the outbox and `useResolvedId` | Move to an internal module that the entry points share. Apps keep `createTempId`, `resolveTempId`, `useResolvedId` and `createIdRegistry` (with `create`, `resolve`, `status` and `subscribe`) |
| `reviveMutationError` | `mutaflow/tabs`, `@mutaflow/testkit` | Keep. Testkit needs it, and it is useful to anyone who sends events between processes |
| `resolveFlowContract` | `mutaflow/next/server`, testkit, docs | Keep |

## 2. Two hooks for each outcome

`FlowConfig` has `onSuccess` and `afterSuccess`, and `onError` and `afterError`. The pairs differ only in their context: `onSuccess` gets `{ input, result }`, while `afterSuccess` gets that and more (`flowId`, `attempt`, `meta`, `invalidations`, ...). Which one to use is a question nobody should have to ask.

**Proposal:** give `onSuccess` and `onError` the full context. Since it is a superset of the current one, no existing callback breaks. Then deprecate `afterSuccess` and `afterError` in 0.8 and remove them in 1.0. `beforeRun` and `onSettled` stay.

Nothing depends on the pair being two hooks. `runFlow` calls `onSuccess` and then `afterSuccess` right after reconcile, in the same `try`, so an error thrown by either fails the run the same way. `onError` and `afterError` are likewise called one after the other.

## 3. Run options that only mutaflow passes

`FlowRunOptions.applyOptimistic` exists for `useOptimisticFlow`. `FlowRunOptions.undoDelayMs` exists for the outbox and testkit, which replay queued runs without the undo window. Neither is meant for apps.

**Proposal:** mark both `@internal` in 0.8 and drop them from the public type in 1.0. mutaflow's own modules keep passing them through an internal type.

## 4. next-safe-action in three places

- `createNextSafeActionAdapter`, `NextSafeActionError` and `isNextSafeActionError` are exported from both `mutaflow/next` and `mutaflow/next-safe-action`.
- `nextSafeAction(action, options)` in `mutaflow/next-safe-action` is another name for `createNextSafeActionAdapter`.
- The `NextSafeAction*` types are exported from the root `mutaflow` as well.

**Proposal:** `mutaflow/next-safe-action` becomes the only home. Deprecate the re-exports in `mutaflow/next` and the root, and the `nextSafeAction` alias.

## 5. Three ways to wrap a server action

These three do the same job:

- `createMutationAction(mutation, handler, bindings, options)` for a `defineMutation`;
- `withFlowContract(contract, action, bindings, options)` for a bare contract;
- `createNextServerHelpers(bindings).withContract(...)`, which binds the cache functions once.

**Proposal:** keep `createMutationAction`, the main path, and `withFlowContract`, for apps without `defineMutation`. Deprecate `createNextServerHelpers`, whose only gain is not repeating `bindings`. Most apps can write a one-line wrapper of their own instead.

**Alternative:** keep `createNextServerHelpers` and add `createMutationAction` to it, so that it covers both paths.

## 6. `createMutationHandler` drops the call context

`createMutationAction` passes `(input, context)` to its handler, with `mutationId` and `traceparent` in `context`. `createMutationHandler`, the HTTP version, passes only `(input)`, even though it reads the mutation id from its header.

**Proposal:** pass the same `context` (additive). A handler written for one then works with the other.

## 7. Names that are easy to mix up

- `UseFlowFormOptions` and `UseFormFlowOptions` are both exported. The second is the first with `parse` optional, used by the `useFlowForm` overload for flows that bring their own parser. **Proposal:** export only `UseFlowFormOptions`, and make `parse` optional in it.
- `useFlowState(events, flowName?)` returns the stage of a flow's latest run, while `useMutationState(flow, { events })` returns its pending and latest runs. **Proposal:** keep both, and say in their docs when to use which. The examples use `useFlowState` for one status line, and `useMutationState` covers more but is heavier.

## 8. Type parameters that do nothing

`optimistic.insert`, `update`, `remove` and `replace` take a type parameter `TResult` that none of their types use. **Proposal:** remove it in 0.8. This breaks only a call that passes all three type arguments by hand. GitHub code search found no such calls, so it was removed rather than deprecated.

## Kept as they are

- `ResourceStore`'s layer methods (`addLayer`, `commitLayer`, ...) stay optional. A custom store without them still works, without layers, so making them required would break custom stores for no gain.
- `FlowRunResult.cancelled` repeats `status === "cancelled"`. It is harmless, and removing it would break code that reads it.
- The `consistency` presets accept `tags`, `paths` and `invalidate`, which overlap. The overlap is documented, and removing either form would break apps for little gain.
