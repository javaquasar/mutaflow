import { isActionFailure, type ActionFailure, type MutaflowFailureCode } from "../../core/actionFailure.js";
import type { ServerActionContext } from "../adapters.js";
import type { Mutation } from "../mutation.js";
import {
  createMutationAction,
  type FlowContractActionOptions,
  type MutationRateLimit,
  type NextCacheBindings,
  type ServerContextResolver,
} from "./index.js";
import type { IdempotencyOptions } from "./idempotency.js";

// The declared codes of a mutation, not inferred from what the handler returns.
type DeclaredCode<T> = [T][T extends any ? 0 : never];

type Authorize<TCtx> = NonNullable<FlowContractActionOptions<any, TCtx>["authorize"]>;

/**
 * What every action of a client shares. `authorize` and the input of
 * `rateLimit.key`, `idempotency.scope` and `audit.input` see any input: they
 * run for every mutation of the client.
 */
export type ActionClientOptions<TCtx> = Omit<
  FlowContractActionOptions<unknown, TCtx>,
  "ctx" | "name" | "precondition" | "authorize" | "rateLimit" | "idempotency"
> & {
  /** `revalidateTag`, `updateTag` and `revalidatePath` from `next/cache`. */
  cache?: NextCacheBindings;
  authorize?: (
    input: unknown,
    context: ServerActionContext | undefined,
    ctx: TCtx,
  ) => boolean | ActionFailure<any> | Promise<boolean | ActionFailure<any>>;
  rateLimit?: MutationRateLimit<unknown, TCtx>;
  idempotency?: IdempotencyOptions<unknown, TCtx>;
};

/** The options of one action of a client: everything but `ctx`, which the client resolves. */
export type ActionClientMutationOptions<TInput, TCtx> = Omit<FlowContractActionOptions<TInput, TCtx>, "ctx">;

// A client may extend the context; without one (undefined) it may start any.
type ContextOf<TCtx> = [TCtx] extends [undefined] ? unknown : TCtx;

export type ActionClient<TCtx> = {
  /**
   * The server action of a `defineMutation` mutation, like `createMutationAction`,
   * with the client's cache bindings, `ctx` and options. The action's own
   * options replace the client's, except `authorize`: the client's runs first,
   * then the action's.
   */
  mutation<TInput, TResult, TCode extends string = string>(
    mutation: Mutation<TInput, TResult, TCode>,
    handler: (
      input: TInput,
      context: ServerActionContext | undefined,
      ctx: TCtx,
    ) => Promise<TResult | ActionFailure<any, DeclaredCode<TCode> | MutaflowFailureCode>>,
    options?: ActionClientMutationOptions<TInput, TCtx>,
  ): (input: TInput, context?: ServerActionContext) => Promise<TResult | ActionFailure<TInput, TCode | MutaflowFailureCode>>;
  /**
   * A client with more: `ctx` gets this client's context and returns the next
   * one, which must keep what this one has (`({ ...ctx, admin })`), or an
   * `ActionFailure` to refuse the call. Its options replace this client's,
   * except `authorize`: this client's runs first.
   */
  extend<TNext extends ContextOf<TCtx> = ContextOf<TCtx>>(
    options: ActionClientOptions<TNext> & {
      ctx?: (ctx: TCtx, context: ServerActionContext | undefined) => TNext | ActionFailure<any> | Promise<TNext | ActionFailure<any>>;
    },
  ): ActionClient<TNext>;
};

function bothAuthorize<TCtx>(first: Authorize<TCtx> | undefined, second: Authorize<TCtx> | undefined): Authorize<TCtx> | undefined {
  if (!first || !second) {
    return first ?? second;
  }

  return async (input, context, ctx) => {
    const verdict = await first(input, context, ctx);
    return verdict === true ? second(input, context, ctx) : verdict;
  };
}

function build<TCtx>(resolveCtx: ServerContextResolver<TCtx> | undefined, shared: ActionClientOptions<TCtx>): ActionClient<TCtx> {
  return {
    mutation(mutation, handler, options = {}) {
      const { cache = {}, ...defaults } = shared;
      const authorize = bothAuthorize(defaults.authorize as Authorize<TCtx> | undefined, options.authorize as Authorize<TCtx> | undefined);

      return createMutationAction(mutation, handler, cache, {
        ...(defaults as FlowContractActionOptions<any, TCtx>),
        ...options,
        ...(resolveCtx ? { ctx: resolveCtx } : {}),
        ...(authorize ? { authorize } : {}),
      });
    },

    extend(options) {
      const { ctx: next, ...rest } = options;
      const authorize = bothAuthorize(shared.authorize as Authorize<any> | undefined, rest.authorize as Authorize<any> | undefined);
      // Each ctx in turn; a failure from any of them ends the call.
      const resolveNext: ServerContextResolver<any> | undefined = next
        ? async (context) => {
            const current = resolveCtx ? await resolveCtx(context) : undefined;
            return isActionFailure(current) ? current : next(current as TCtx, context);
          }
        : resolveCtx;

      return build(resolveNext, {
        ...(shared as ActionClientOptions<any>),
        ...rest,
        ...(authorize ? { authorize } : {}),
      }) as ActionClient<any>;
    },
  };
}

/**
 * Experimental. Shares what the server actions of an app have in common: the
 * cache bindings, who calls (`ctx`), the audit log, tracing, rate limits.
 * Each action then names only its mutation, its handler and its own checks.
 *
 * ```ts
 * // lib/actions.ts (server)
 * export const action = createActionClient({ cache: { revalidateTag, updateTag, revalidatePath }, audit: { write: auditLog.insert } });
 * export const userAction = action.extend({
 *   ctx: async () => {
 *     const user = await currentUser();
 *     return user ? { user } : actionFailure({ code: "unauthorized", message: "Sign in first." });
 *   },
 * });
 *
 * // app/actions.ts
 * "use server";
 * export const deleteTodoAction = userAction.mutation(deleteTodo, (input, _call, { user }) => db.deleteTodo(input.id, user.id), {
 *   authorize: async (input, _call, { user }) => (await db.todoOwner(input.id)) === user.id,
 * });
 * ```
 */
export function createActionClient<TCtx = undefined>(
  options: ActionClientOptions<TCtx> & { ctx?: ServerContextResolver<TCtx> } = {},
): ActionClient<TCtx> {
  const { ctx, ...shared } = options;
  return build(ctx, shared);
}
