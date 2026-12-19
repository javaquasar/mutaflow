# Migrating from next-safe-action

There are two steps, and you can stop after the first.

## Step 1: keep the action, wrap it in a flow

No server change. The client gets optimistic updates, rollback, concurrency and retries:

```ts
import { createNextSafeActionFlow } from "mutaflow/next-safe-action";

export const renameTodoFlow = createNextSafeActionFlow({
  name: "renameTodo",
  action: renameTodoAction, // actionClient.inputSchema(schema).action(...)
  optimistic: { target: "todos", apply: (todos, input) => todos.map((todo) => (todo.id === input.id ? { ...todo, title: input.title } : todo)) },
});
```

- `serverError` and `validationErrors` become a `NextSafeActionError` (`isNextSafeActionError`), and the change rolls back.
- `useFlowForm` maps `validationErrors`, flattened or formatted, to form fields.
- Report expected errors with `returnValidationErrors`, not `actionFailure`: next-safe-action would return an `actionFailure` as successful `data`.

## Step 2: move the action to `createMutationAction`

For idempotent retries, guards and one definition per mutation:

| next-safe-action | mutaflow |
|---|---|
| `actionClient.inputSchema(schema)` | `defineMutation({ name, input: schema })` |
| `.action(async ({ parsedInput }) => ...)` | the handler of `createMutationAction(mutation, handler, cache)` |
| `createSafeActionClient({ ... })` shared by the actions | `createActionClient({ cache, audit, ... })`, then `client.mutation(mutation, handler)` |
| `.use(authMiddleware)` that puts the user in `ctx` | `client.extend({ ctx: async () => ({ user }) })`, or `ctx` on one action: typed, passed to the checks and the handler; return an `actionFailure` to stop |
| a check that the user may do this | `authorize: (input, call, ctx) => ...` |
| rate-limit middleware | `rateLimit: { limiter, limit, windowMs, key }` |
| `returnValidationErrors(...)` | `return actionFailure({ fieldErrors })` |
| `useAction(action)` | `useFlow(mutation.client(action))` or `useFlowForm` |
| `useActionState(safeAction)` for a form that works without JavaScript | `useFlowForm(flow, { formAction: createFormAction(mutation, action) })` |
| `handleServerError` to report a thrown error and send a safe message | `handleError: (error, info) => (report(error), actionFailure({ code: "internal", message }))` |
| typed errors (`returnValidationErrors`) | `actionFailure({ code, fieldErrors })`, with the codes declared in `defineMutation<Input, Result, Codes>` and read with `isFlowActionError(error, mutation)` |
| `useAction(action, { onSuccess, onError, onSettled })` | the same callbacks in `useFlow(flow, { ... })`, `useFlowForm` or `run(input, { ... })`; `onExecute` is `beforeRun` on the flow |
| (none) | `idempotency`: a retry gets the saved answer |

```ts
export const renameTodo = defineMutation<RenameInput, Todo>({ name: "renameTodo", invalidate: [{ kind: "tag", value: "todos" }] });

export const renameTodoAction = createMutationAction(renameTodo, (input) => db.rename(input), { revalidateTag }, {
  idempotency: { store: idempotencyStore },
  ctx: async () => {
    const user = await currentUser();
    return user ? { user } : actionFailure({ code: "unauthorized" });
  },
  authorize: (input, _call, { user }) => user.canEdit(input.id),
});

export const renameTodoFlow = renameTodo.client(renameTodoAction); // "use client"
```

Move actions one at a time; both kinds work side by side. The full example is [examples/integrations/src/migrate/from-next-safe-action.ts](../../examples/integrations/src/migrate/from-next-safe-action.ts); `tests/recipes.test.mjs` runs it.
