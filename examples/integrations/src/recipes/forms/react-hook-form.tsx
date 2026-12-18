// Recipe: react-hook-form. The form library keeps the field state and checks
// the schema as the user types; mutaflow runs the submission: the optimistic
// item, retries, events, and the server's answer as field errors.
import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useForm, type FieldValues, type Path, type UseFormSetError } from "react-hook-form";
import { isFlowActionError } from "mutaflow";
import { useOptimisticFlow } from "mutaflow/react";

import { createTodo, createTodoInput, type CreateTodoFlow, type CreateTodoInput, type Todo } from "./create-todo";

/**
 * Puts the failure the server returned (`actionFailure`) into the form: each
 * field error on its field, a form error (or the message of a failure without
 * field errors) on `root.server`. Returns false for any other error.
 */
export function setServerErrors<T extends FieldValues>(error: unknown, setError: UseFormSetError<T>): boolean {
  if (!isFlowActionError(error)) {
    return false;
  }

  let fields = 0;
  for (const [field, messages] of Object.entries(error.fieldErrors) as Array<[string, string[] | undefined]>) {
    if (messages?.[0]) {
      setError(field as Path<T>, { type: "server", message: messages[0] });
      fields += 1;
    }
  }

  const formMessage = error.formErrors[0] ?? (fields === 0 ? error.message : undefined);
  if (formMessage) {
    setError("root.server", { type: "server", message: formMessage });
  }
  return true;
}

export function CreateTodoForm({ flow, todos }: { flow: CreateTodoFlow; todos: Todo[] }) {
  const create = useOptimisticFlow(flow, todos);
  // What the user types, and what the schema makes of it (trimmed): the flow input.
  const form = useForm<{ title: string }, unknown, CreateTodoInput>({
    resolver: standardSchemaResolver(createTodoInput),
    defaultValues: { title: "" },
  });
  const { errors, isSubmitting } = form.formState;

  // handleSubmit calls this only with values the schema accepted (trimmed).
  const onSubmit = form.handleSubmit(async (input) => {
    const result = await create.run(input);

    if (result.status === "success") {
      form.reset();
    } else if (result.status === "error" && !setServerErrors(result.error, form.setError)) {
      form.setError("root.server", { type: "server", message: "Could not save. Try again." });
    }

    // The codes declared with the mutation are typed here.
    if (isFlowActionError(result.error, createTodo) && result.error.code === "rate_limited") {
      form.setError("root.server", { type: "server", message: "Too many todos at once. Wait a moment." });
    }
  });

  return (
    <form onSubmit={onSubmit}>
      <input {...form.register("title")} aria-label="Title" aria-invalid={Boolean(errors.title)} />
      {errors.title ? <p role="alert">{errors.title.message}</p> : null}
      {errors.root?.server ? <p role="alert">{errors.root.server.message}</p> : null}
      <button type="submit" disabled={isSubmitting}>
        Add
      </button>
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
