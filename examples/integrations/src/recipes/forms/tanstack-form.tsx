// Recipe: TanStack Form. The form library keeps the field state and checks
// the schema; mutaflow runs the submission in the form's async submit
// validator, so the server's field errors land on the fields like any other
// validation error.
import { useForm, type GlobalFormValidationError } from "@tanstack/react-form";
import { isFlowActionError } from "mutaflow";
import { useOptimisticFlow } from "mutaflow/react";

import { createTodoInput, type CreateTodoFlow, type CreateTodoInput, type Todo } from "./create-todo";

/**
 * The failure the server returned (`actionFailure`) as TanStack Form errors:
 * each field error on its field, a form error (or the message of a failure
 * without field errors) on the form. `undefined` for any other error.
 */
export function serverErrors<T>(error: unknown): GlobalFormValidationError<T> | undefined {
  if (!isFlowActionError(error)) {
    return undefined;
  }

  const fields: Record<string, string> = {};
  for (const [field, messages] of Object.entries(error.fieldErrors) as Array<[string, string[] | undefined]>) {
    if (messages?.[0]) {
      fields[field] = messages[0];
    }
  }

  const form = error.formErrors[0] ?? (Object.keys(fields).length === 0 ? error.message : undefined);
  return { ...(form ? { form } : {}), fields } as GlobalFormValidationError<T>;
}

export function CreateTodoForm({ flow, todos }: { flow: CreateTodoFlow; todos: Todo[] }) {
  const create = useOptimisticFlow(flow, todos);
  const form = useForm({
    defaultValues: { title: "" } as CreateTodoInput,
    validators: {
      // Any Standard Schema; it must pass before the submission runs.
      onSubmit: createTodoInput,
      // Runs the flow; what it returns are the form's errors.
      onSubmitAsync: async ({ value }) => {
        const result = await create.run(createTodoInput.parse(value));
        if (result.status === "error") {
          return serverErrors<CreateTodoInput>(result.error) ?? "Could not save. Try again.";
        }
        return undefined;
      },
    },
    // Called once the submission succeeded.
    onSubmit: ({ formApi }) => formApi.reset(),
  });

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <form.Field name="title">
        {(field) => (
          <>
            <input
              aria-label="Title"
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              aria-invalid={field.state.meta.errors.length > 0}
            />
            {field.state.meta.errors[0] ? <p role="alert">{errorText(field.state.meta.errors[0])}</p> : null}
          </>
        )}
      </form.Field>
      <form.Subscribe selector={(state) => [state.errorMap.onSubmit, state.isSubmitting] as const}>
        {([formError, isSubmitting]) => (
          <>
            {typeof formError === "string" ? <p role="alert">{formError}</p> : null}
            <button type="submit" disabled={isSubmitting}>
              Add
            </button>
          </>
        )}
      </form.Subscribe>
      <ul>
        {create.state.map((todo) => (
          <li key={todo.id}>
            {todo.title}
            {todo.pending ? " (saving)" : ""}
          </li>
        ))}
      </ul>
    </form>
  );
}

// A schema issue is an object with a message; a server error is a string.
function errorText(error: unknown): string {
  return typeof error === "string" ? error : ((error as { message?: string } | undefined)?.message ?? String(error));
}
