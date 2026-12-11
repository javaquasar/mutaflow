# @mutaflow/eslint-plugin

ESLint rules that catch the Mutaflow mistakes code review misses: a server action without a contract, a write that is not safe to retry, a cache tag typed as a string, a flow without a stable name.

## Install

```bash
npm install -D @mutaflow/eslint-plugin
```

```js
// eslint.config.js (flat config, ESLint 9 or 10)
import mutaflow from "@mutaflow/eslint-plugin";
import tsParser from "@typescript-eslint/parser";

export default [
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: { parser: tsParser },
  },
  mutaflow.configs.recommended,
];
```

The rules read the syntax only (no type information), so they work on JavaScript, and on TypeScript with `@typescript-eslint/parser`.

## Rules

| Rule | In `recommended` | What it catches |
|---|---|---|
| `mutaflow/server-action-contract` | error | A bare exported function in a `"use server"` module |
| `mutaflow/idempotent-writes` | error | `createMutationAction` / `withFlowContract` / `createMutationHandler` without `idempotency` or `precondition` |
| `mutaflow/no-string-tags` | warn | `revalidateTag("todos")`, `cacheTag("todos")`, `{ kind: "tag", value: "todos" }` |
| `mutaflow/flow-name` | error | `createFlow({...})` without a string `name` |

### server-action-contract

In a module that starts with `"use server"`, every exported function must be a `createMutationAction(...)` (or `withFlowContract`, `createBatchAction`, `createMutationHandler`). A bare action invalidates nothing, validates nothing and is not idempotent, and the client cannot see its contract.

```ts
"use server";

// ✗ The server action "renameTodo" has no contract
export async function renameTodo(input: RenameInput) {
  await db.todo.update(input);
}
```

```ts
"use server";
import { createMutationAction } from "mutaflow/next/server";
import { renameTodo } from "@/lib/mutations"; // defineMutation({ name: "renameTodo", ... })

// ✓
export const renameTodoAction = createMutationAction(renameTodo, (input) => db.todo.update(input), { revalidateTag, updateTag }, {
  idempotency: { store },
});
```

Options: `allow` (names that may stay bare, e.g. `["signOut"]`) and `wrappers` (your own wrappers that add a contract, e.g. `["authedAction"]`).

### idempotent-writes

The client retries an attempt that got no answer, and the outbox sends it again after a reload. Without `idempotency` (the same mutation id runs once) or `precondition` (a stale version is a conflict), a lost answer applies the change twice.

```ts
// ✗ createMutationAction has neither idempotency nor precondition
createMutationAction(chargeCard, handler, cache);

// ✓
createMutationAction(chargeCard, handler, cache, { idempotency: { store: createRedisIdempotencyStore(redis) } });
createMutationAction(renameTodo, handler, cache, { precondition: { current: (input) => db.todoVersion(input.id) } });
```

Options passed as a variable or with a spread are not checked. `allow` takes mutation names that are safe to repeat (`["markAllRead"]`).

### no-string-tags

Tags come from one registry, so a read and the mutations that refresh it cannot drift apart, and `mutaflow-contracts` can check them:

```ts
// ✗
revalidateTag("todos");
cacheTag(`todo:${id}`);
const contract = { invalidate: [{ kind: "tag", value: "todos" }] };

// ✓
cacheTag(...cacheTags(tags.todos.byId(id)));
const contract = { consistency: () => consistency.immediate({ tags: [tags.todos.list()] }) };
```

### flow-name

The outbox finds queued runs by flow name after a reload, tabs share queues by it, and recordings, faults and devtools show it. A function name does not survive minification, and a computed name changes between builds.

```ts
// ✗
createFlow({ action: renameTodoAction });
createFlow({ name: renameTodoAction.name, action: renameTodoAction });

// ✓
createFlow({ name: "renameTodo", action: renameTodoAction });
```

Flows from `defineMutation(...).client()` already have the mutation's name.

## Checking the whole contract

The rules look at one file at a time. To check that every read of the app is refreshed by some mutation, run `mutaflow-contracts` from `@mutaflow/testkit` in CI.
