import { actionFailure, type ActionFailure, type ActionFailureInit } from "../core/actionFailure.js";
import { createFlow } from "../core/createFlow.js";
import { formDataToObject, formParser, issuesToFormErrors, type StandardSchemaLike } from "../core/form.js";
import type { FlowConfig, FlowContract, FlowDefinition, FlowMeta } from "../types.js";
import { createServerActionAdapter } from "./adapters.js";
import { withFlowContract, type FlowContractActionOptions, type NextCacheBindings } from "./server/index.js";

/**
 * What the server action and the client flow of one mutation share. Declare it
 * in a module that both sides import (no "use client" / "use server").
 */
export type MutationDefinition<TInput, TResult> = FlowContract<TInput, TResult> & {
  /** Stable flow name for events, devtools, spans and Sentry tags. */
  name: string;
  /**
   * Validates the input on the client (`parse`, before the flow runs) and again
   * on the server (`server`, before the handler runs). Any Standard Schema:
   * zod, valibot, arktype. The server validates the parsed value, so transforms
   * such as `trim()` must give the same result when applied twice.
   */
  input?: StandardSchemaLike<TInput>;
};

/** Client flow options: everything `createFlow` takes except what the mutation defines. */
export type MutationClientOptions<TInput, TResult, TMeta extends FlowMeta, TState> = Omit<
  FlowConfig<TInput, TResult, TMeta, TState>,
  "action" | "name" | "invalidate" | "consistency"
>;

export type Mutation<TInput, TResult> = {
  readonly name: string;
  /** The `invalidate` / `consistency` contract, applied by `server` and reported by `client`. */
  readonly contract: FlowContract<TInput, TResult>;
  readonly input?: StandardSchemaLike<TInput>;
  /**
   * `parse` for `useFlowForm`: validates the form with the input schema and
   * throws `FlowFormValidationError` on issues. Without a schema it returns the
   * form values unvalidated.
   */
  parse(formData: FormData): Promise<TInput>;
  /**
   * Wraps the handler as the server action. The input is validated with the
   * schema first; issues are returned as an `ActionFailure` with field errors
   * and the handler does not run. After the handler succeeds, the contract is
   * applied through the `next/cache` bindings.
   */
  server(
    handler: (input: TInput) => Promise<TResult | ActionFailure<any>>,
    bindings: NextCacheBindings,
    options?: FlowContractActionOptions,
  ): (input: TInput) => Promise<TResult | ActionFailure<TInput>>;
  /** Builds the client flow for the server action, with the mutation's name and contract. */
  client<TMeta extends FlowMeta = FlowMeta, TState = any>(
    serverAction: (input: TInput) => Promise<TResult | ActionFailure<any>>,
    options?: MutationClientOptions<TInput, TResult, TMeta, TState>,
  ): FlowDefinition<TInput, TResult, TMeta, TState>;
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
 * // app/actions.ts ("use server")
 * export const createTodoAction = createTodo.server(insertTodo, { revalidateTag, updateTag, revalidatePath });
 *
 * // lib/flows.ts ("use client")
 * export const createTodoFlow = createTodo.client(createTodoAction, { optimistic: optimistic.insert(...) });
 *
 * // component
 * const form = useFlowForm(createTodoFlow, { parse: createTodo.parse, state: todos });
 * ```
 */
export function defineMutation<TInput, TResult>(definition: MutationDefinition<TInput, TResult>): Mutation<TInput, TResult> {
  const { name, input: schema, invalidate, consistency } = definition;
  const contract: FlowContract<TInput, TResult> = { invalidate, consistency };
  const parseWithSchema = schema ? formParser(schema) : undefined;

  return {
    name,
    contract,
    input: schema,

    async parse(formData) {
      return parseWithSchema
        ? parseWithSchema(formData)
        : (formDataToObject(formData) as TInput);
    },

    server(handler, bindings, options) {
      const validated = async (input: TInput): Promise<TResult | ActionFailure<any>> => {
        if (!schema) {
          return handler(input);
        }

        // Server actions are public endpoints: never trust the client's validation.
        const result = await schema["~standard"].validate(input);

        if (result.issues) {
          const { fieldErrors, formErrors } = issuesToFormErrors(result.issues);

          return actionFailure<TInput>({
            code: "invalid_input",
            // Issue paths come from the schema of TInput, so they are input fields.
            fieldErrors: fieldErrors as ActionFailureInit<TInput>["fieldErrors"],
            formErrors,
          });
        }

        return handler(result.value);
      };

      return withFlowContract(contract, validated, bindings, options);
    },

    client(serverAction, options) {
      return createFlow({
        ...options,
        ...contract,
        name,
        action: createServerActionAdapter(serverAction, { name }),
      });
    },
  };
}
