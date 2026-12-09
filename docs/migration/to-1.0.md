# Migrating to 1.0

1.0 removes the APIs that 0.8 deprecated, starting with 1.0.0-rc.0. In 0.8 they all still work, and editors strike them through (`@deprecated since 0.8: use ...`), so you can move one at a time. Once nothing in your code is struck through, 1.0 needs no other change.

The experimental entry points (`mutaflow/realtime`, `saga`, `query`, `swr`, `postgres`, `react-native`) are not part of this list: they may still change after 1.0, as each release's changelog says.

## Hooks

`onSuccess` and `onError` now get the same context as `afterSuccess` and `afterError`: the input and the result or error, plus `flowId`, `attempt`, `meta`, `invalidations`, `consistency`, `redirectTo` and `cancelled`. Callbacks written for 0.7 keep working, since they read only fields that are still there.

| 0.x | 1.0 |
|---|---|
| `afterSuccess: (ctx) => ...` | `onSuccess: (ctx) => ...` |
| `afterError: (ctx) => ...` | `onError: (ctx) => ...` |

If a flow has both, put the two bodies in one `onSuccess` (or `onError`): `onSuccess` ran first.

## next-safe-action

Everything for next-safe-action comes from `mutaflow/next-safe-action`:

| 0.x | 1.0 |
|---|---|
| `createNextSafeActionAdapter`, `NextSafeActionError`, `isNextSafeActionError` from `mutaflow/next` | the same names from `mutaflow/next-safe-action` |
| `NextSafeActionLike`, `NextSafeActionResult`, `NextSafeActionErrorKind`, `NextSafeActionAdapterOptions` from `mutaflow` | the same names from `mutaflow/next-safe-action` |
| `nextSafeAction(action, options)` | `createNextSafeActionAdapter(action, options)` |

## Server helpers

`createNextServerHelpers(bindings)` goes. Pass the bindings to the functions it wrapped:

| 0.x | 1.0 |
|---|---|
| `helpers.withContract(contract, action, options)` | `withFlowContract(contract, action, bindings, options)`, or `createMutationAction(mutation, handler, bindings, options)` for a `defineMutation` |
| `helpers.applyContract(contract, input, result, options)` | `applyFlowContract(contract, input, result, bindings, options)` |
| `helpers.applyConsistency(preset, options)` | `applyNextServerConsistency(preset, bindings, options)` |

To keep not repeating the bindings, write a wrapper of your own:

```ts
const withContract = <I, R>(contract: FlowContract<I, R>, action: (input: I) => Promise<R>) =>
  withFlowContract(contract, action, { revalidateTag, revalidatePath, updateTag });
```

## Forms

`UseFormFlowOptions` goes; use `UseFlowFormOptions`, where `parse` is now optional (a `defineMutation` flow brings its own parser).

## Exports that were internal

These leave the public API. Nothing in an app should need them:

| 0.x | 1.0 |
|---|---|
| `resolveFlowAction`, `isFlowActionAdapter` | `createFlow` takes an action or an adapter as it is |
| `getInstalledFaultInjector()` | keep the injector you passed to `installFaultInjector` |
| `unwrapActionResult(value)` | `if (isActionFailure(value)) throw new FlowActionError(value)` |
| `deepEqual` | `isDeepStrictEqual` from `node:util`, or a helper of your own |
| `defaultIdRegistry` | `createTempId`, `resolveTempId` and `useResolvedId`, which use it |
| `IdRegistry`'s `begin`, `settle`, `fail`, `queue`, `references`, `rewrite`, `rewriteKnown` | `create`, `resolve`, `status` and `subscribe` stay; runs and the outbox call the others |
| `runFlow` options `applyOptimistic` and `undoDelayMs` | `useOptimisticFlow` passes the first; the flow's `undo` option replaces the second |

## Already changed in 0.8

These are not deprecations, and need a change only in rare code:

- `optimistic.insert`, `update`, `remove` and `replace` no longer take an unused third type argument `TResult`. A call that passed all three type arguments by hand passes the first two.
- `createMutationHandler` passes its handler a second argument, the call context (`mutationId`, `traceparent`), as `createMutationAction` does.
- Node.js 24 or later on the server.
