import type { ActionFailure, MutaflowFailureCode, MutationConflict, MutationVersion } from "../core/actionFailure.js";
import { createFlow } from "../core/createFlow.js";
import { mergeChanges, type FieldConflict, type MergeOptions } from "../core/merge.js";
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
  /**
   * What the server action may send back. `createMutationAction` answers with
   * the schema's value instead of what the handler returned, so a database row
   * does not carry fields the client should not see (zod objects drop fields
   * they do not name). A result that does not match is not sent: the change was
   * made, so its caches are refreshed and a retry does not repeat it, and the
   * client gets a failure with code `"invalid_output"`.
   */
  output?: StandardSchemaLike<TResult>;
  /**
   * Where the input carries the version of the record the user edited, for
   * optimistic locking. `createMutationAction` with `precondition` compares it
   * with the version on the server and answers a stale edit with a conflict
   * (`getConflict(error)` on the client); `rebase` puts the current version
   * in, to save the edit anyway ("keep mine").
   */
  version?: MutationVersionField<TInput>;
};

export type MutationVersionField<TInput> = {
  read(input: TInput): MutationVersion | undefined;
  write(input: TInput, version: MutationVersion): TInput;
};

/** Client flow options: everything `createFlow` takes except what the mutation defines. */
export type MutationClientOptions<TInput, TResult, TMeta extends FlowMeta, TState> = Omit<
  FlowConfig<TInput, TResult, TMeta, TState>,
  "action" | "name" | "invalidate" | "consistency"
>;

export type MutationMergeResult<TInput> = {
  /** The merged edit on the current version. A conflicting field holds the saved value. */
  input: TInput;
  conflicts: FieldConflict[];
  clean: boolean;
};

/**
 * `TCode` is the union of failure codes the server action may return, besides
 * mutaflow's own (`MutaflowFailureCode`); `string` when not declared.
 */
export type Mutation<TInput, TResult, TCode extends string = string> = {
  readonly kind: "mutaflow.mutation";
  /**
   * Type only, never set: the failures of the mutation, read by
   * `createMutationAction` and `isFlowActionError(error, mutation)`.
   */
  readonly "~failure"?: ActionFailure<TInput, TCode | MutaflowFailureCode>;
  readonly name: string;
  /** The `invalidate` / `consistency` contract, applied by the server action and reported by the flow. */
  readonly contract: FlowContract<TInput, TResult>;
  readonly input?: StandardSchemaLike<TInput>;
  readonly output?: StandardSchemaLike<TResult>;
  readonly version?: MutationVersionField<TInput>;
  /**
   * The input with the server's current version from a conflict: run it to
   * save the edit over the other change ("keep mine"). Throws when the
   * mutation has no `version`, or the record was deleted (`currentVersion: null`).
   */
  rebase(input: TInput, conflict: MutationConflict): TInput;
  /**
   * Three-way merge of the edit with the record as it is now
   * (`conflict.current`), both made from `base`, the record the user loaded.
   * Fields only one side changed merge; `input` is the merged edit on the
   * current version, ready to run when `clean`. Needs `version`, and a
   * conflict with `current` (a precondition with `value` sends it).
   */
  merge(input: TInput, conflict: MutationConflict, base: Partial<TInput>, options?: MergeOptions): MutationMergeResult<TInput>;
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
 * Defines a mutation once for both sides of a Next.js app:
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
 *
 * The third type argument declares the failure codes the server action may
 * return, e.g. `defineMutation<CreateTodoInput, Todo, "taken">`: the handler
 * may return only those and mutaflow's own, and `isFlowActionError(error, createTodo)`
 * types `error.code` with them on the client.
 */
export function defineMutation<TInput, TResult, TCode extends string = string>(
  definition: MutationDefinition<TInput, TResult>,
): Mutation<TInput, TResult, TCode> {
  const { name, input: schema, output, invalidate, consistency, invalidateOnFailure, version } = definition;
  const contract: FlowContract<TInput, TResult> = { invalidate, consistency, ...(invalidateOnFailure ? { invalidateOnFailure } : {}) };
  const parseWithSchema = schema ? formParser(schema) : undefined;

  async function parse(formData: FormData): Promise<TInput> {
    return parseWithSchema ? parseWithSchema(formData) : (formDataToObject(formData) as TInput);
  }

  return {
    kind: "mutaflow.mutation",
    name,
    contract,
    input: schema,
    ...(output ? { output } : {}),
    ...(version ? { version } : {}),
    parse,

    rebase(input, conflict) {
      if (!version) {
        throw new Error(`defineMutation(${name}): rebase needs \`version\` in the mutation definition.`);
      }

      if (conflict.currentVersion === null) {
        throw new Error(`defineMutation(${name}): the record was deleted; there is no version to save over.`);
      }

      return version.write(input, conflict.currentVersion);
    },

    merge(input, conflict, base, options) {
      if (!version) {
        throw new Error(`defineMutation(${name}): merge needs \`version\` in the mutation definition.`);
      }

      if (conflict.currentVersion === null) {
        throw new Error(`defineMutation(${name}): the record was deleted; there is nothing to merge with.`);
      }

      if (!conflict.current || typeof conflict.current !== "object") {
        throw new Error(
          `defineMutation(${name}): merge needs the current record in the conflict (precondition \`current\` with \`value\`).`,
        );
      }

      // Only the fields of the input, all on the version of the edit: the
      // version itself is not a change to merge.
      const fields = Object.keys(input as object);
      const pick = (record: object) =>
        Object.fromEntries(fields.filter((key) => key in record).map((key) => [key, (record as Record<string, unknown>)[key]]));
      const onMyVersion = (record: object) => version.write(pick(record) as TInput, version.read(input)!) as Record<string, unknown>;

      const result = mergeChanges(
        { base: onMyVersion(base as object), mine: input as Record<string, unknown>, theirs: onMyVersion(conflict.current as object) },
        options,
      );

      return {
        input: version.write(result.merged as TInput, conflict.currentVersion),
        conflicts: result.conflicts,
        clean: result.clean,
      };
    },

    client(serverAction, options) {
      const flow = createFlow({
        ...options,
        // `invalidateOnFailure` is the server's: the client cannot tell a
        // failure of the handler from a refusal before it.
        invalidate,
        consistency,
        name,
        // The context carries the mutation id for `idempotency` on the server.
        action: createServerActionAdapter(serverAction, { name, forwardContext: true }),
      });

      return { ...flow, parse };
    },
  };
}
