import type { ActionFailure } from "../core/actionFailure.js";
import { createFlow } from "../core/createFlow.js";
import { formDataToObject, formParser, type StandardSchemaLike } from "../core/form.js";
import type { FlowConfig, FlowContract, FlowMeta, FormFlowDefinition } from "../types.js";
import { createServerActionAdapter, type ServerActionContext } from "./adapters.js";

/**
 * What the server action and the client flow of one mutation share. Declare it
 * in a module that both sides import (no "use client" / "use server").
 */
export type MutationDefinition<TInput, TResult> = FlowContract<TInput, TResult> & {
  /** Stable flow name for events, devtools, spans and Sentry tags. */
  name: string;
  /**
   * Validates the input in the form (`parse`, before the flow runs) and again
   * in the server action (`createMutationAction`, before the handler runs).
   * Any Standard Schema: zod, valibot, arktype. The server validates the parsed
   * value, so transforms such as `trim()` must give the same result twice.
   */
  input?: StandardSchemaLike<TInput>;
};

/** Client flow options: everything `createFlow` takes except what the mutation defines. */
export type MutationClientOptions<TInput, TResult, TMeta extends FlowMeta, TState> = Omit<
  FlowConfig<TInput, TResult, TMeta, TState>,
  "action" | "name" | "invalidate" | "consistency"
>;

export type Mutation<TInput, TResult> = {
  readonly kind: "mutaflow.mutation";
  readonly name: string;
  /** The `invalidate` / `consistency` contract, applied by the server action and reported by the flow. */
  readonly contract: FlowContract<TInput, TResult>;
  readonly input?: StandardSchemaLike<TInput>;
  /**
   * Reads the input from a form and validates it with the input schema,
   * throwing `FlowFormValidationError` on issues. Without a schema it returns
   * the form values unvalidated.
   */
  parse(formData: FormData): Promise<TInput>;
  /**
   * Builds the client flow for the server action, with the mutation's name and
   * contract. The flow carries `parse`, so `useFlowForm(flow, { state })` needs
   * no `parse` option.
   */
  client<TMeta extends FlowMeta = FlowMeta, TState = any>(
    serverAction: (input: TInput, context?: ServerActionContext) => Promise<TResult | ActionFailure<any>>,
    options?: MutationClientOptions<TInput, TResult, TMeta, TState>,
  ): FormFlowDefinition<TInput, TResult, TMeta, TState>;
};

/**
 * Experimental. Defines a mutation once for both sides of a Next.js app:
 *
 * ```ts
 * // lib/todos.mutation.ts (shared)
 * export const createTodo = defineMutation<CreateTodoInput, Todo>({
 *   name: "createTodo",
 *   input: z.object({ title: z.string().trim().min(1, "Title is required") }),
 *   consistency: ({ result }) => consistency.immediate({ tags: [tags.todos.byId(result.id)] }),
 * });
 *
 * // app/actions.ts ("use server"), with mutaflow/next/server
 * export const createTodoAction = createMutationAction(createTodo, insertTodo, { revalidateTag, updateTag, revalidatePath });
 *
 * // lib/flows.ts ("use client")
 * export const createTodoFlow = createTodo.client(createTodoAction, { optimistic: optimistic.insert(...) });
 *
 * // component
 * const form = useFlowForm(createTodoFlow, { state: todos });
 * ```
 */
export function defineMutation<TInput, TResult>(definition: MutationDefinition<TInput, TResult>): Mutation<TInput, TResult> {
  const { name, input: schema, invalidate, consistency } = definition;
  const contract: FlowContract<TInput, TResult> = { invalidate, consistency };
  const parseWithSchema = schema ? formParser(schema) : undefined;

  async function parse(formData: FormData): Promise<TInput> {
    return parseWithSchema
      ? parseWithSchema(formData)
      : (formDataToObject(formData) as TInput);
  }

  return {
    kind: "mutaflow.mutation",
    name,
    contract,
    input: schema,
    parse,

    client(serverAction, options) {
      const flow = createFlow({
        ...options,
        ...contract,
        name,
        // The context carries the mutation id for `idempotency` on the server.
        action: createServerActionAdapter(serverAction, { name, forwardContext: true }),
      });

      return { ...flow, parse };
    },
  };
}
