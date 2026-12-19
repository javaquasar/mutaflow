# Recipe: Form Libraries (react-hook-form, TanStack Form)

`useFlowForm` covers a plain `<form action>`. A form with a form library keeps the library for the field state and the schema checks as the user types, and runs the submission through a flow. Mutaflow then adds the optimistic item, retries, the event log, and the server's `actionFailure` as errors on the fields.

Both examples use one mutation, declared once for the server action and the client flow:

```ts
export const createTodoInput = z.object({ title: z.string().trim().min(1, "Title is required") });
export const createTodo = defineMutation<CreateTodoInput, Todo, "title_taken">({ name: "createTodo", input: createTodoInput });
export const createTodoFlow = createTodo.client(createTodoAction, { optimistic: optimistic.insert({ item: (input) => ({ id: "temp", ...input }) }) });
```

## react-hook-form

```tsx
const create = useOptimisticFlow(createTodoFlow, todos);
const form = useForm<{ title: string }, unknown, CreateTodoInput>({
  resolver: standardSchemaResolver(createTodoInput), // from @hookform/resolvers
  defaultValues: { title: "" },
});

const onSubmit = form.handleSubmit(async (input) => {
  const result = await create.run(input);
  if (result.status === "success") form.reset();
  else if (result.status === "error") setServerErrors(result.error, form.setError);
});
```

`setServerErrors` is part of the example, about 15 lines. It reads the failure with `getFormErrors(error)` from `mutaflow`, which gives `{ fieldErrors, formErrors }` (the message of a failure without field errors is a form error). Each field error goes on its field with `setError(field, ...)`, and a form error goes on `root.server`.

- **The schema runs twice.** In the form, `handleSubmit` calls the flow only with values the schema accepted, already transformed (trimmed). The server action checks them again, because it is a public endpoint.
- **What the user typed stays** after a failure, because react-hook-form does not reset the fields. Call `form.reset()` only after a success.
- `formState.isSubmitting` is true while the flow runs, retries included.

## TanStack Form

```tsx
const create = useOptimisticFlow(createTodoFlow, todos);
const form = useForm({
  defaultValues: { title: "" },
  validators: {
    onSubmit: createTodoInput, // any Standard Schema
    onSubmitAsync: async ({ value }) => {
      const result = await create.run(createTodoInput.parse(value));
      return result.status === "error" ? (serverErrors(result.error) ?? "Could not save. Try again.") : undefined;
    },
  },
  onSubmit: ({ formApi }) => formApi.reset(),
});
```

The flow runs in the async submit validator. Whatever the validator returns becomes the form's errors, so `serverErrors` (also part of the example) turns `getFormErrors(error)` into `{ form, fields }`. The fields' server errors then show like any other validation error, in `field.state.meta.errors`. `onSubmit` is called only when the validator returned nothing, which means the submission succeeded.

- The sync `onSubmit` schema must pass before the flow runs. Parse inside the validator to send the transformed values.
- A thrown error, not an `actionFailure`, becomes a form error here ("Could not save").

## Both

- **Typed codes.** With the codes declared in `defineMutation`, `isFlowActionError(result.error, createTodo)` types `result.error.code`. Use it for a failure that needs more than a message, such as `"rate_limited"` with `retryAfterMs`.
- **No JavaScript, no form.** These forms need JavaScript. For a form that must work before the page is hydrated, use `useFlowForm` with `formAction` (see [Before JavaScript has loaded](../../packages/mutaflow/README.md#before-javascript-has-loaded)).

The full examples are [react-hook-form.tsx](../../examples/integrations/src/recipes/forms/react-hook-form.tsx) and [tanstack-form.tsx](../../examples/integrations/src/recipes/forms/tanstack-form.tsx), with the shared [create-todo.ts](../../examples/integrations/src/recipes/forms/create-todo.ts). `tests/form-recipes.test.mjs` renders both with the real libraries.
