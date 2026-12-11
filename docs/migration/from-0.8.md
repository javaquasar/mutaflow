# Migrating from 0.8 to 1.0

1.0 removes what 0.8 deprecated, and nothing else you call changes. An app that builds on 0.8 without deprecation warnings builds on 1.0 as it is.

```sh
npm install mutaflow@next @mutaflow/devtools@next @mutaflow/testkit@next @mutaflow/eslint-plugin@next
```

TypeScript reports every removed name: an import that is no longer exported, an option or a method that is not in the type. Replace each as the table says.

JavaScript, and a TypeScript config built apart from the `createFlow(...)` call, get no such report. Two of the removals then fail when the code runs:

- an import of a removed name: Node stops with `does not provide an export named ...`; a bundler warns that the export was not found, and the value is `undefined`.
- `afterSuccess` or `afterError` in a flow config: `createFlow` throws a `TypeError` that names the replacement. Before, the hook would have stopped being called, without a word.

## What replaces what

| 0.8 | 1.0 |
|---|---|
| `afterSuccess` in `createFlow` | `onSuccess`: same context |
| `afterError` in `createFlow` | `onError`: same context |
| `createNextSafeActionAdapter`, `NextSafeActionError`, `isNextSafeActionError` from `mutaflow/next` | the same names from `mutaflow/next-safe-action` |
| `NextSafeActionLike`, `NextSafeActionResult`, `NextSafeActionErrorKind`, `NextSafeActionAdapterOptions` types from `mutaflow` | the same types from `mutaflow/next-safe-action` |
| `nextSafeAction` from `mutaflow/next-safe-action` | `createNextSafeActionAdapter`, which it called |
| `createNextServerHelpers(bindings)` from `mutaflow/next/server` | `withFlowContract(contract, action, bindings, options)`, `applyFlowContract(contract, input, result, bindings)`, `applyNextServerConsistency(preset, bindings)` and `applyNextInvalidations(invalidations, bindings)`: the helpers' methods, with the bindings passed |
| `UseFormFlowOptions` type | `UseFlowFormOptions` |
| `resolveFlowAction(action)`, `isFlowActionAdapter(action)` | nothing: `createFlow` takes an action or an adapter as it is |
| `unwrapActionResult(value)` | `if (isActionFailure(value)) throw new FlowActionError(value)` |
| `getInstalledFaultInjector()` | the injector you passed to `installFaultInjector` |
| `deepEqual(a, b)` | `isDeepStrictEqual(a, b)` from `node:util`, or a helper of your own |
| `defaultIdRegistry` | `createTempId()`, `resolveTempId(id)` and `useResolvedId(id)`, which use it; or a registry of your own from `createIdRegistry()` |
| `registry.begin`, `settle`, `fail`, `queue`, `references`, `rewrite`, `rewriteKnown` on an `IdRegistry` | nothing: runs and the outbox call them. Keep `create`, `resolve`, `status` and `subscribe` |
| `applyOptimistic` and `undoDelayMs` in `runFlow` options | nothing: only `useOptimisticFlow`, the outbox and `@mutaflow/testkit` passed them. For a delay to undo, `undo: { delayMs }` on the flow |

## Examples

Hooks:

```ts nocheck
// 0.8
createFlow({ name: "save", action: saveTodo, afterSuccess: ({ result }) => track(result) });
```

```ts
import { createFlow } from "mutaflow";

declare function saveTodo(input: { title: string }): Promise<{ id: string; title: string }>;
declare function track(todo: { id: string }): void;

// 1.0
export const save = createFlow({ name: "save", action: saveTodo, onSuccess: ({ result }) => track(result) });
```

Server helpers:

```ts nocheck
// 0.8
const { withContract } = createNextServerHelpers({ revalidateTag, revalidatePath });
export const renameTodoAction = withContract(contract, renameTodo);
```

```ts
import { revalidatePath, revalidateTag } from "next/cache";
import type { FlowContract } from "mutaflow";
import { withFlowContract } from "mutaflow/next/server";

declare const contract: FlowContract<{ id: string; title: string }, { id: string }>;
declare function renameTodo(input: { id: string; title: string }): Promise<{ id: string }>;

// 1.0
const cache = { revalidateTag, revalidatePath };
export const renameTodoAction = withFlowContract(contract, renameTodo, cache);
```

A returned failure:

```ts nocheck
// 0.8
const result = unwrapActionResult(await saveAction(input));
```

```ts
import { FlowActionError, isActionFailure, type ActionFailure } from "mutaflow";

declare function saveAction(input: { title: string }): Promise<{ id: string } | ActionFailure>;

// 1.0
export async function save(input: { title: string }) {
  const result = await saveAction(input);
  if (isActionFailure(result)) throw new FlowActionError(result);
  return result;
}
```

## What else you may notice

These are fixes; nothing to change in your code.

- A run queued behind another with the same `concurrency` key starts once the result before it is confirmed, not as soon as it has an answer.
- A subscriber that throws no longer stops the other subscribers or fails the run; the error is logged as `[mutaflow] … listener failed`.
- Peer dependencies have upper bounds: `react` `^19.0.0`, `swr` `^2.3.0`, and for the ESLint plugin `eslint` `^9.0.0 || ^10.0.0`.
- With `idempotency`, an id is claimed for `pendingTtlMs` (5 minutes) while the handler runs, not for `ttlMs`, and a store that fails after the handler ran no longer turns the answer into an error.
- `RedisSubscribe` gets a third argument, `onGap`: call it when the subscriber's connection is back, and browsers refresh what they missed. A function that takes two arguments still fits.

The [changelog](../../CHANGELOG.md) has the full list.
