import {
  actionFailure,
  conflictFailure,
  isActionFailure,
  isFlowActionError,
  type ActionFailure,
  type ActionFailureInit,
  type MutaflowFailureCode,
  type MutationVersion,
} from "../../core/actionFailure.js";
import { resolveFailureInvalidations, resolveFlowContract } from "../../core/contract.js";
import { issuesToFormErrors, type StandardSchemaLike } from "../../core/form.js";
import {
  parseTraceparent,
  type OtelAttributes,
  type OtelContextApiLike,
  type OtelSpanLike,
  type OtelTraceApiLike,
  type OtelTracerLike,
} from "../../otel.js";
import type { ConsistencyPreset, FlowContract, InvalidateEntry } from "../../types.js";
import type { ServerActionContext } from "../adapters.js";
import type { BatchAction, BatchItemResult } from "../batch.js";
import type { AuditEntry, RateLimiter } from "./guards.js";
import type { Mutation } from "../mutation.js";
import { fingerprintInput, readMutationId, type IdempotencyOptions } from "./idempotency.js";

export { createMemoryRateLimiter, type AuditEntry, type RateLimiter, type RateLimitResult } from "./guards.js";
export {
  createMemoryIdempotencyStore,
  fingerprintInput,
  type IdempotencyOptions,
  type IdempotencyRecord,
  type IdempotencyStore,
} from "./idempotency.js";

/** `redirect()`, `notFound()` and the like: Next.js control flow, not errors. */
function isNextControlFlow(error: unknown): boolean {
  const digest = error && typeof error === "object" ? (error as { digest?: unknown }).digest : undefined;
  return (
    typeof digest === "string" &&
    (digest.startsWith("NEXT_") || digest === "DYNAMIC_SERVER_USAGE" || digest === "BAILOUT_TO_CLIENT_SIDE_RENDERING")
  );
}

// The declared codes of a mutation, not inferred from what the handler returns.
// (Local version of TS 5.4 NoInfer.)
type DeclaredCode<T> = [T][T extends any ? 0 : never];

export type NextPathType = "page" | "layout";

/**
 * The second argument of `revalidateTag`: a `cacheLife` profile name such as
 * `"max"`, or `{ expire }` in seconds. Next.js 16 requires it; Next.js 15
 * ignores it.
 */
export type NextRevalidateTagProfile = string | { expire?: number };

/**
 * Pass the functions from `next/cache`. Works with Next.js 15 and 16; on
 * Next.js 16 also pass `updateTag` for read-your-own-writes.
 */
export type NextCacheBindings = {
  revalidateTag?: (tag: string, profile: NextRevalidateTagProfile) => void | Promise<void>;
  updateTag?: (tag: string) => void | Promise<void>;
  revalidatePath?: (path: string, type?: NextPathType) => void | Promise<void>;
};

export type NextServerExecutionSummary = {
  strategy: ConsistencyPreset["strategy"];
  readYourOwnWrites: boolean;
  invalidations: InvalidateEntry[];
  updatedTags: string[];
  revalidatedTags: string[];
  revalidatedPaths: string[];
};

export type ApplyInvalidationsOptions = {
  strategy?: ConsistencyPreset["strategy"];
  readYourOwnWrites?: boolean;
  pathType?: NextPathType;
  /**
   * The profile passed to `revalidateTag`. Defaults to `"max"` for
   * stale-while-revalidate and to `{ expire: 0 }` (expire now) otherwise.
   */
  revalidateProfile?: NextRevalidateTagProfile;
};

function dedupe(values: string[]) {
  return [...new Set(values)];
}

function splitInvalidations(invalidations: InvalidateEntry[]) {
  return {
    tags: dedupe(invalidations.filter((entry) => entry.kind === "tag").map((entry) => entry.value)),
    paths: dedupe(invalidations.filter((entry) => entry.kind === "path").map((entry) => entry.value)),
  };
}

export async function applyNextInvalidations(
  invalidations: InvalidateEntry[],
  bindings: NextCacheBindings,
  options: ApplyInvalidationsOptions = {},
): Promise<NextServerExecutionSummary> {
  const strategy = options.strategy ?? "manual";
  const readYourOwnWrites = options.readYourOwnWrites ?? strategy === "immediate";
  const { tags, paths } = splitInvalidations(invalidations);
  const updatedTags: string[] = [];
  const revalidatedTags: string[] = [];
  const revalidatedPaths: string[] = [];

  for (const tag of tags) {
    if (readYourOwnWrites && bindings.updateTag) {
      await bindings.updateTag(tag);
      updatedTags.push(tag);
      continue;
    }

    if (bindings.revalidateTag) {
      // Always pass a profile: Next.js 16 deprecates the one-argument call.
      const profile = options.revalidateProfile ?? (strategy === "stale-while-revalidate" ? "max" : { expire: 0 });
      await bindings.revalidateTag(tag, profile);
      revalidatedTags.push(tag);
    }
  }

  for (const path of paths) {
    if (bindings.revalidatePath) {
      await bindings.revalidatePath(path, options.pathType);
      revalidatedPaths.push(path);
    }
  }

  return {
    strategy,
    readYourOwnWrites,
    invalidations,
    updatedTags,
    revalidatedTags,
    revalidatedPaths,
  };
}

export async function applyNextServerConsistency(
  preset: ConsistencyPreset,
  bindings: NextCacheBindings,
  options: Omit<ApplyInvalidationsOptions, "strategy" | "readYourOwnWrites"> = {},
): Promise<NextServerExecutionSummary> {
  return applyNextInvalidations(preset.invalidations, bindings, {
    ...options,
    strategy: preset.strategy,
    readYourOwnWrites: preset.readYourOwnWrites,
  });
}

export type ApplyFlowContractOptions = {
  pathType?: NextPathType;
  /** The profile passed to `revalidateTag`; see `ApplyInvalidationsOptions.revalidateProfile`. */
  revalidateProfile?: NextRevalidateTagProfile;
};

/**
 * Optimistic locking: compare the version the client edited with the version
 * the record has now, before the handler runs.
 */
export type MutationPrecondition<TInput, TCtx = undefined> = {
  /**
   * The version the client expects, from the input. `createMutationAction`
   * reads it with the mutation's `version.read` when this is left out.
   */
  expected?: (input: TInput) => MutationVersion | undefined;
  /**
   * The record as it is now: its version and, to show the user what changed,
   * its value. `undefined` when it no longer exists.
   */
  current: (
    input: TInput,
    ctx: TCtx,
  ) => { version: MutationVersion; value?: unknown } | undefined | Promise<{ version: MutationVersion; value?: unknown } | undefined>;
  /**
   * Refuse an input without a version with code `"precondition_required"`,
   * instead of letting it overwrite whatever is there. Default: true.
   */
  required?: boolean;
};

// Failures returned before the handler ran (authorize, precondition, input
// validation): nothing changed, so `invalidateOnFailure` is not applied.
const refusals = new WeakSet<object>();

function refuse<T extends ActionFailure<any> | undefined>(failure: T): T {
  if (failure) {
    refusals.add(failure);
  }
  return failure;
}

/**
 * Checks a precondition: a failure to return, or `undefined` to go on. The
 * check is a fast path for the user; the handler's own write must still be
 * conditional (`UPDATE ... WHERE version = $expected`), because another
 * request can change the record between the check and the write.
 */
export async function checkPrecondition<TInput, TCtx = undefined>(
  precondition: MutationPrecondition<TInput, TCtx>,
  input: TInput,
  ctx?: TCtx,
): Promise<ActionFailure<TInput> | undefined> {
  const expected = precondition.expected?.(input);

  if (expected === undefined) {
    return precondition.required === false
      ? undefined
      : refuse(
          actionFailure<TInput>({
            code: "precondition_required",
            message: "This change does not say which version of the record it was made on.",
          }),
        );
  }

  const current = await precondition.current(input, ctx as TCtx);

  if (!current) {
    return refuse(conflictFailure<TInput>({ expectedVersion: expected, currentVersion: null }));
  }

  if (current.version !== expected) {
    return refuse(
      conflictFailure<TInput>({
        expectedVersion: expected,
        currentVersion: current.version,
        ...(current.value !== undefined ? { current: current.value } : {}),
      }),
    );
  }

  return undefined;
}

/** What `ctx` returns: the context, or a failure that ends the call. */
export type ServerContextResolver<TCtx> = (
  context: ServerActionContext | undefined,
) => TCtx | ActionFailure<any> | Promise<TCtx | ActionFailure<any>>;

export type FlowContractActionOptions<TInput = any, TCtx = undefined> = ApplyFlowContractOptions & {
  /**
   * Resolves what every check and the handler need once per call, e.g. the
   * user: `ctx: async () => ({ user: await currentUser() })`. The value is
   * passed to `authorize`, `rateLimit.key`, `idempotency.scope`,
   * `precondition.current` and the handler, after the call's context, and
   * its type follows from what `ctx` returns. Return an `ActionFailure`
   * (e.g. code `"unauthorized"`) to end the call before anything else runs.
   *
   * It runs first, before `rateLimit`, and gets the call's context but not
   * the input, which is not validated yet.
   */
  ctx?: ServerContextResolver<TCtx>;
  /** Called after the invalidations were applied, e.g. for logging. */
  onApplied?: (summary: NextServerExecutionSummary) => void | Promise<void>;
  /**
   * Records each call as an OpenTelemetry span named `mutaflow server <name>`:
   * the outcome, the failure code and fields, and the tags and paths that were
   * updated or revalidated. Pass `trace.getTracer(...)` from `@opentelemetry/api`.
   * With Next.js instrumentation the span is a child of the request span.
   * Input and result are not recorded.
   */
  tracer?: OtelTracerLike;
  /**
   * Makes the server span a child of the browser span of the same mutation, so
   * one mutation is one trace. Pass `{ trace, context }` from
   * `@opentelemetry/api`. The flow sends the `traceparent` when its event
   * store has `createOpenTelemetrySink`. Without this option, the server span
   * links to the browser span and stays in the request's trace.
   *
   * The trace id comes from the client: enable it where you trust client
   * trace context, as you would for a `traceparent` request header.
   */
  continueTrace?: { trace: OtelTraceApiLike; context: OtelContextApiLike };
  /** The name in spans. Defaults to the mutation name or the action's function name. */
  name?: string;
  /**
   * Runs the action at most once per mutation id. The client flow sends the
   * same id with every attempt (`defineMutation(...).client()` does; with
   * `createServerActionAdapter` pass `forwardContext: true`). When a retry
   * arrives after the first call succeeded, for example because its response
   * was lost, the stored result is returned and the action does not run again.
   * A call without a mutation id runs as usual.
   */
  idempotency?: IdempotencyOptions<TInput, TCtx>;
  /**
   * Answers an edit of a record that changed since the user loaded it with a
   * conflict (`conflictFailure`), before the handler runs. It is checked after
   * `idempotency`: a retry of an edit that was saved gets the saved result,
   * not a conflict with its own change.
   */
  precondition?: MutationPrecondition<TInput, TCtx>;
  /**
   * Checks that the caller may run this mutation, after validation and
   * before the precondition and the handler. Return `false` for a failure
   * with code `"forbidden"`, or an `ActionFailure` of your own.
   */
  authorize?: (
    input: TInput,
    context: ServerActionContext | undefined,
    ctx: TCtx,
  ) => boolean | ActionFailure<any> | Promise<boolean | ActionFailure<any>>;
  /**
   * Allows `limit` calls per `windowMs` for each key, e.g. per user. A call
   * over the limit is answered with code `"rate_limited"` and `retryAfterMs`,
   * before anything but `ctx` runs.
   */
  rateLimit?: MutationRateLimit<TInput, TCtx>;
  /**
   * Writes one entry per call: the action, the mutation id, how it ended and
   * how long it took. Input is left out unless `input` picks a part of it.
   * `actor` reads who made the call from what `ctx` resolved, e.g.
   * `({ user }) => user.id`; a call refused by `ctx` has no actor.
   * A `write` or `actor` that throws is logged and does not change the answer.
   */
  audit?: {
    write: (entry: AuditEntry) => void | Promise<void>;
    input?: (input: TInput) => unknown;
    actor?: (ctx: TCtx) => string | undefined;
  };
  /**
   * Sends the invalidations of each successful call to other users' browsers,
   * e.g. `hub.publish` of `createInvalidationHub` from `mutaflow/realtime`;
   * those of `invalidateOnFailure` after a failed one.
   * Called once per mutation: not again for a replayed retry. A broadcast that
   * throws is logged and does not change the answer.
   */
  broadcast?: (message: { action: string; invalidations: InvalidateEntry[]; mutationId?: string }) => void | Promise<void>;
  /**
   * Runs the audit write and the broadcast after the response is sent, so the
   * user does not wait for them: pass `after` from `next/server`. Without it
   * they run before the action answers. What they record is the same; a task
   * that throws is logged.
   */
  after?: (task: () => Promise<void>) => void;
  /**
   * Called when the call throws an error that is not an expected failure: a
   * bug, the database down. Report it, and return an `ActionFailure` to answer
   * with it instead of the error, whose message Next.js hides in production:
   * `handleError: (error) => (report(error), actionFailure({ code: "internal", message: "Something went wrong." }))`.
   * Return nothing to rethrow the error. `redirect()`, `notFound()` and
   * Next.js's other control-flow errors are rethrown without calling it.
   * `info.input` is the input as it was sent, not validated: the error may
   * come before validation. `info.ctx` is undefined when `ctx` had not resolved.
   */
  handleError?: (
    error: unknown,
    info: { action: string; input: TInput; mutationId?: string; ctx: TCtx | undefined },
  ) => void | ActionFailure<any> | Promise<void | ActionFailure<any>>;
};

export type MutationRateLimit<TInput, TCtx = undefined> = {
  limiter: RateLimiter;
  limit: number;
  windowMs: number;
  /**
   * Whose calls are counted together, e.g. `async () => (await auth()).userId`,
   * or `(input, call, { user }) => user.id`. Counted per action: the limiter
   * key is `mutaflow:rate:<action>:<key>`, so actions sharing a limiter and a
   * key do not share their count, and the key needs no action name.
   */
  key: (input: TInput, context: ServerActionContext | undefined, ctx: TCtx) => string | Promise<string>;
};

/** Runs `authorize`: a failure to return, or undefined to go on. */
async function checkAuthorization<TInput, TCtx>(
  authorize: NonNullable<FlowContractActionOptions<TInput, TCtx>["authorize"]>,
  input: TInput,
  context: ServerActionContext | undefined,
  ctx: TCtx,
): Promise<ActionFailure<TInput> | undefined> {
  const verdict = await authorize(input, context, ctx);

  if (verdict === true) {
    return undefined;
  }

  return refuse(
    isActionFailure(verdict)
      ? (verdict as ActionFailure<TInput>)
      : actionFailure<TInput>({ code: "forbidden", message: "You are not allowed to do this." }),
  );
}

/**
 * What comes before the handler: `authorize`, then the precondition. A
 * failure to return, or undefined to go on. A `FlowActionError` thrown by a
 * check is a refusal as well, not a failure of the handler.
 */
async function runChecks<TInput, TCtx>(
  { authorize, precondition }: Pick<FlowContractActionOptions<TInput, TCtx>, "authorize" | "precondition">,
  input: TInput,
  context: ServerActionContext | undefined,
  ctx: TCtx,
): Promise<ActionFailure<TInput> | undefined> {
  try {
    return (
      (authorize ? await checkAuthorization(authorize, input, context, ctx) : undefined) ??
      (precondition ? await checkPrecondition(precondition, input, ctx) : undefined)
    );
  } catch (error) {
    if (isFlowActionError(error)) {
      return refuse(error.toFailure() as ActionFailure<TInput>);
    }

    throw error;
  }
}

const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_IDEMPOTENCY_WAIT_MS = 10_000;
const DEFAULT_IDEMPOTENCY_PENDING_TTL_MS = 5 * 60 * 1000;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// SpanStatusCode.ERROR from @opentelemetry/api.
const SPAN_STATUS_ERROR = 2;

function compactAttributes(attributes: OtelAttributes): OtelAttributes {
  return Object.fromEntries(Object.entries(attributes).filter(([, value]) => value !== undefined));
}

async function traceServerAction<T>(
  tracer: OtelTracerLike | undefined,
  name: string,
  run: (span: OtelSpanLike | undefined) => Promise<T>,
  options: { traceparent?: unknown; continueTrace?: FlowContractActionOptions["continueTrace"] } = {},
): Promise<T> {
  if (!tracer) {
    return run(undefined);
  }

  const spanName = `mutaflow server ${name}`;
  const attributes = { "mutaflow.flow.name": name, "mutaflow.side": "server" };
  const clientSpan = parseTraceparent(options.traceparent);

  async function inSpan(span: OtelSpanLike): Promise<T> {
    try {
      return await run(span);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      span.setAttributes({ "mutaflow.status": "error" });
      span.recordException(error instanceof Error ? error : message);
      span.setStatus({ code: SPAN_STATUS_ERROR, message });
      throw error;
    } finally {
      span.end();
    }
  }

  if (clientSpan && options.continueTrace) {
    // A child of the browser span, active while the handler runs.
    const { trace, context } = options.continueTrace;
    const parent = trace.setSpanContext(context.active(), clientSpan);
    const span = tracer.startSpan(spanName, { attributes: { ...attributes, "mutaflow.trace.continued": true } }, parent);
    return context.with(trace.setSpan(parent, span), () => inSpan(span));
  }

  const spanOptions = clientSpan ? { attributes, links: [{ context: clientSpan }] } : { attributes };

  return tracer.startActiveSpan ? tracer.startActiveSpan(spanName, spanOptions, inSpan) : inSpan(tracer.startSpan(spanName, spanOptions));
}

function recordFailure(span: OtelSpanLike | undefined, failure: ActionFailure<any>) {
  // An expected outcome (validation, conflict), not a span error.
  span?.setAttributes(
    compactAttributes({
      "mutaflow.status": "failure",
      "mutaflow.failure.code": failure.code,
      "mutaflow.failure.fields": Object.keys(failure.fieldErrors ?? {}),
    }),
  );
}

/**
 * Applies a flow contract on the server for a mutation that succeeded: resolves
 * its `invalidate` and `consistency` for the input and the result, and calls
 * the Next.js cache functions. `withFlowContract` and `createMutationAction`
 * use it; call it directly when something else builds the action, such as
 * next-safe-action:
 *
 * ```ts
 * "use server";
 * export const createTodoAction = actionClient
 *   .inputSchema(createTodoInput)
 *   .action(async ({ parsedInput }) => {
 *     const todo = await insertTodo(parsedInput);
 *     await applyFlowContract(createTodoContract, parsedInput, todo, { revalidateTag, updateTag, revalidatePath });
 *     return todo;
 *   });
 * ```
 *
 * Returns what was applied. Call it only after the mutation succeeded.
 */
export async function applyFlowContract<TInput, TResult>(
  contract: FlowContract<TInput, TResult>,
  input: TInput,
  result: TResult,
  bindings: NextCacheBindings,
  options: ApplyFlowContractOptions = {},
): Promise<NextServerExecutionSummary> {
  const { invalidations, consistency } = resolveFlowContract(contract, input, result);

  return applyNextInvalidations(invalidations, bindings, {
    pathType: options.pathType,
    revalidateProfile: options.revalidateProfile,
    strategy: consistency?.strategy ?? "manual",
    readYourOwnWrites: consistency?.readYourOwnWrites ?? false,
  });
}

/**
 * Wraps a server action so that the invalidations declared in a flow contract
 * are applied on the server after the action succeeds.
 *
 * ```ts
 * // app/actions.ts
 * "use server";
 * export const createTodoAction = withFlowContract(
 *   createTodoContract,
 *   async (input: CreateTodoInput) => insertTodo(input.title),
 *   { revalidateTag, updateTag, revalidatePath },
 * );
 * ```
 *
 * The client flow spreads the same contract into `createFlow`, so the tags and
 * paths are declared once and both sides report identical invalidations.
 * Nothing is invalidated when the action throws or returns `actionFailure(...)`,
 * except the contract's `invalidateOnFailure`, for a failure that changed data.
 * When applying the contract fails after the action succeeded, the error is
 * logged and the action's result is returned: the change was made.
 * A thrown `FlowActionError` is returned as an `ActionFailure`, because Next.js
 * hides the message of thrown errors in production.
 */
export function withFlowContract<TInput, TResult, TCtx = undefined>(
  contract: FlowContract<TInput, TResult>,
  action: (input: TInput, context: ServerActionContext | undefined, ctx: TCtx) => Promise<TResult | ActionFailure<any>>,
  bindings: NextCacheBindings,
  options: FlowContractActionOptions<TInput, TCtx> = {},
): (input: TInput, context?: ServerActionContext) => Promise<TResult | ActionFailure<TInput>> {
  return contractAction(contract, action, bindings, options);
}

/** `withFlowContract`, with the schema of the result for `createMutationAction`. */
function contractAction<TInput, TResult, TCtx>(
  contract: FlowContract<TInput, TResult>,
  action: (input: TInput, context: ServerActionContext | undefined, ctx: TCtx) => Promise<TResult | ActionFailure<any>>,
  bindings: NextCacheBindings,
  options: FlowContractActionOptions<TInput, TCtx>,
  output?: StandardSchemaLike<TResult>,
): (input: TInput, context?: ServerActionContext) => Promise<TResult | ActionFailure<TInput>> {
  const name = options.name || action.name || "serverAction";
  const { precondition, authorize, rateLimit, audit, handleError, ctx: resolveCtx } = options;
  // After the response with `options.after`, else now. The task logs its own errors.
  async function runLater(task: () => Promise<void>) {
    if (options.after) {
      options.after(task);
      return;
    }
    await task();
  }
  // What a call learns on the way, for the audit entry and handleError.
  // `unsent`: the change was made, but its result did not match `output`.
  type CallState = { replayed: boolean; unsent?: boolean; actor?: string; ctx?: TCtx; handledError?: boolean };
  // Without `ctx`, the context is passed only when the call has one: `action(input)` stays a one-argument call.
  const call = (input: TInput, context: ServerActionContext | undefined, ctx: TCtx) =>
    resolveCtx
      ? action(input, context, ctx)
      : context === undefined
        ? (action as (input: TInput) => ReturnType<typeof action>)(input)
        : (action as (input: TInput, context: ServerActionContext) => ReturnType<typeof action>)(input, context);
  // authorize, then precondition, then the action.
  const guarded = async (input: TInput, context: ServerActionContext | undefined, ctx: TCtx) =>
    (await runChecks({ authorize, precondition }, input, context, ctx)) ?? call(input, context, ctx);

  async function succeed(span: OtelSpanLike | undefined, input: TInput, result: TResult, fresh?: { mutationId: string | undefined }) {
    let summary: NextServerExecutionSummary;

    try {
      summary = await applyFlowContract(contract, input, result, bindings, options);
    } catch (error) {
      // The change was made. An error here would make the client roll it back,
      // and free the mutation id, so that a retry would make it again.
      console.error(`[mutaflow] ${name}: could not apply the cache contract; the change was made`, error);
      span?.setAttributes({ "mutaflow.status": "success", "mutaflow.cache_error": true });
      return result;
    }

    span?.setAttributes(
      compactAttributes({
        "mutaflow.status": "success",
        "mutaflow.consistency": summary.strategy,
        "mutaflow.invalidations": summary.invalidations.map((entry) => `${entry.kind}:${entry.value}`),
        "mutaflow.updated_tags": summary.updatedTags,
        "mutaflow.revalidated_tags": summary.revalidatedTags,
        "mutaflow.revalidated_paths": summary.revalidatedPaths,
      }),
    );

    if (summary.invalidations.length > 0) {
      await options.onApplied?.(summary);
    }

    if (fresh) {
      await sendBroadcast(summary.invalidations, fresh.mutationId);
    }

    return result;
  }

  async function sendBroadcast(invalidations: InvalidateEntry[], mutationId: string | undefined) {
    const broadcast = options.broadcast;
    if (!broadcast || invalidations.length === 0) {
      return;
    }

    const message = { action: name, invalidations, ...(mutationId ? { mutationId } : {}) };
    await runLater(async () => {
      try {
        await broadcast(message);
      } catch (error) {
        console.error("[mutaflow] broadcast failed", error);
      }
    });
  }

  function fail(span: OtelSpanLike | undefined, failure: ActionFailure<any>) {
    recordFailure(span, failure);
    return failure as ActionFailure<TInput>;
  }

  /** A failure of the handler: applies `invalidateOnFailure`, if any. */
  async function failHandler(
    span: OtelSpanLike | undefined,
    input: TInput,
    failure: ActionFailure<any>,
    context: ServerActionContext | undefined,
  ) {
    if (contract.invalidateOnFailure && !refusals.has(failure)) {
      try {
        const invalidations = resolveFailureInvalidations(contract, input, failure as ActionFailure<TInput>);
        const summary = await applyNextInvalidations(invalidations, bindings, {
          pathType: options.pathType,
          revalidateProfile: options.revalidateProfile,
          strategy: "immediate",
        });
        span?.setAttributes(
          compactAttributes({
            "mutaflow.invalidations": summary.invalidations.map((entry) => `${entry.kind}:${entry.value}`),
            "mutaflow.updated_tags": summary.updatedTags,
            "mutaflow.revalidated_tags": summary.revalidatedTags,
            "mutaflow.revalidated_paths": summary.revalidatedPaths,
          }),
        );
        // Other users may have seen what the handler changed, or undid.
        await sendBroadcast(summary.invalidations, readMutationId(context));
      } catch (error) {
        // The failure is the answer; a cache error must not replace it.
        console.error(`[mutaflow] ${name}: could not apply invalidateOnFailure`, error);
        span?.setAttributes({ "mutaflow.cache_error": true });
      }
    }

    return fail(span, failure);
  }

  /**
   * The result as `output` lets it out, or undefined when it does not match.
   * The log has the paths and messages of the issues, not the result.
   */
  async function checkOutput(schema: StandardSchemaLike<TResult>, result: TResult): Promise<{ value: TResult } | undefined> {
    const problem = `[mutaflow] ${name}: the result does not match \`output\` and was not sent; the change was made`;

    try {
      const checked = await schema["~standard"].validate(result);

      if (!checked.issues) {
        return { value: checked.value };
      }

      console.error(
        problem,
        checked.issues.map(({ path = [], message }) => {
          const keys = path.map((segment) => String(typeof segment === "object" ? segment.key : segment));
          return keys.length > 0 ? `${keys.join(".")}: ${message}` : message;
        }),
      );
    } catch (error) {
      console.error(problem, error);
    }

    return undefined;
  }

  /** Answers a call whose change was made with a result that may not be sent. */
  function unsent(span: OtelSpanLike | undefined, callState: CallState, failure: ActionFailure<any>) {
    callState.unsent = true;
    span?.setAttributes({ "mutaflow.status": "success", "mutaflow.output_error": true });
    return failure as ActionFailure<TInput>;
  }

  /** Runs the action; `ok` tells whether the mutation happened. */
  async function execute(
    span: OtelSpanLike | undefined,
    input: TInput,
    context: ServerActionContext | undefined,
    ctx: TCtx,
    callState: CallState,
  ) {
    let result: TResult | ActionFailure<any>;

    try {
      result = await guarded(input, context, ctx);
    } catch (error) {
      // Returned, not thrown: Next.js hides the message of thrown errors in production.
      if (isFlowActionError(error)) {
        return { ok: false as const, value: await failHandler(span, input, error.toFailure(), context) };
      }

      throw error;
    }

    // The contract is for a change that was made; `invalidateOnFailure` is for
    // what a failed handler changed anyway.
    if (isActionFailure(result)) {
      return { ok: false as const, value: await failHandler(span, input, result, context) };
    }

    const fresh = { mutationId: readMutationId(context) };
    const checked = output ? await checkOutput(output, result as TResult) : { value: result as TResult };

    if (!checked) {
      // The caches are refreshed from what the handler returned, on the server only.
      await succeed(span, input, result as TResult, fresh);
      const failure = actionFailure({
        code: "invalid_output",
        message: "The change was saved, but its result could not be shown. Reload the page.",
      });
      return { ok: true as const, value: unsent(span, callState, failure) };
    }

    return { ok: true as const, value: await succeed(span, input, checked.value, fresh) };
  }

  async function executeOnce(
    span: OtelSpanLike | undefined,
    input: TInput,
    mutationId: string,
    idempotency: IdempotencyOptions<TInput, TCtx>,
    context: ServerActionContext | undefined,
    ctx: TCtx,
    callState: CallState,
  ): Promise<TResult | ActionFailure<TInput>> {
    const { store } = idempotency;
    const ttlMs = idempotency.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS;
    const scope = idempotency.scope ? `${await idempotency.scope(input, ctx)}:` : "";
    const key = `mutaflow:${name}:${scope}${mutationId}`;
    const fingerprint = fingerprintInput(input);
    const deadline = Date.now() + (idempotency.waitMs ?? DEFAULT_IDEMPOTENCY_WAIT_MS);
    // The claim holds while the handler runs. If the server dies mid-call, or
    // the store fails before the result is in, it expires after this, not
    // after ttlMs, and a retry runs the handler again.
    const pendingTtlMs = Math.min(idempotency.pendingTtlMs ?? DEFAULT_IDEMPOTENCY_PENDING_TTL_MS, ttlMs);

    let record = await store.claim(key, fingerprint, pendingTtlMs);
    let pollMs = 50;

    // A retry while the first call still runs: wait for its result. If the
    // first call fails, the key is released and this call claims it.
    while (record?.state === "pending" && record.fingerprint === fingerprint && Date.now() < deadline) {
      await sleep(Math.min(pollMs, Math.max(0, deadline - Date.now())));
      pollMs = Math.min(pollMs * 2, 500);
      record = (await store.get(key)) ?? (await store.claim(key, fingerprint, pendingTtlMs));
    }

    if (record) {
      span?.setAttributes({ "mutaflow.idempotency": "replayed" });
      callState.replayed = record.fingerprint === fingerprint && record.state === "done";

      if (record.fingerprint !== fingerprint) {
        return fail(
          span,
          actionFailure({
            code: "idempotency_key_reused",
            message: "This mutation id was already used with another input.",
          }),
        );
      }

      if (record.state === "pending") {
        return fail(
          span,
          actionFailure({
            code: "mutation_in_progress",
            message: "This change is still being saved. Try again in a moment.",
          }),
        );
      }

      // The first call made the change and had no result to send; neither has this one.
      if (isActionFailure(record.result)) {
        return unsent(span, callState, record.result);
      }

      // Applied again: the response that carried the first invalidation was
      // lost, and read-your-own-writes needs it in this response.
      return succeed(span, input, record.result as TResult);
    }

    span?.setAttributes({ "mutaflow.idempotency": "new" });

    let outcome: Awaited<ReturnType<typeof execute>>;

    // The store failing after the handler ran (Redis restarting, say) must not
    // turn the outcome into another one: the change was made, or it failed.
    // The claim then expires after pendingTtlMs.
    const release = async () => {
      try {
        await store.release(key);
      } catch (error) {
        console.error(`[mutaflow] idempotency: could not free ${key} after a failed call`, error);
      }
    };

    try {
      outcome = await execute(span, input, context, ctx, callState);
    } catch (error) {
      await release();
      throw error;
    }

    if (outcome.ok) {
      try {
        await store.complete(key, { state: "done", fingerprint, result: outcome.value }, ttlMs);
      } catch (error) {
        console.error(`[mutaflow] idempotency: could not store the result of ${key}; the change was made`, error);
      }
    } else {
      await release();
    }

    return outcome.value;
  }

  async function writeAudit(entry: AuditEntry) {
    await runLater(async () => {
      try {
        await audit?.write(entry);
      } catch (error) {
        console.error("[mutaflow] audit write failed", error);
      }
    });
  }

  async function guardedCall(
    span: OtelSpanLike | undefined,
    input: TInput,
    context: ServerActionContext | undefined,
    callState: CallState,
  ): Promise<TResult | ActionFailure<TInput>> {
    let ctx = undefined as TCtx;

    if (resolveCtx) {
      const resolved = await resolveCtx(context);

      if (isActionFailure(resolved)) {
        return fail(span, resolved);
      }

      ctx = resolved as TCtx;
      callState.ctx = ctx;

      if (audit?.actor) {
        try {
          callState.actor = audit.actor(ctx);
        } catch (error) {
          console.error("[mutaflow] audit actor failed", error);
        }
      }
    }

    if (rateLimit) {
      const key = `mutaflow:rate:${name}:${await rateLimit.key(input, context, ctx)}`;
      const verdict = await rateLimit.limiter.hit(key, rateLimit.limit, rateLimit.windowMs);

      if (!verdict.allowed) {
        return fail(
          span,
          actionFailure({
            code: "rate_limited",
            message: "Too many requests. Try again in a moment.",
            retryAfterMs: verdict.retryAfterMs,
          }),
        );
      }
    }

    const mutationId = options.idempotency ? readMutationId(context) : undefined;

    if (options.idempotency && mutationId) {
      return executeOnce(span, input, mutationId, options.idempotency, context, ctx, callState);
    }

    return (await execute(span, input, context, ctx, callState)).value;
  }

  // guardedCall, with an unexpected error handed to `handleError`.
  async function answer(
    span: OtelSpanLike | undefined,
    input: TInput,
    context: ServerActionContext | undefined,
    callState: CallState,
  ): Promise<TResult | ActionFailure<TInput>> {
    try {
      return await guardedCall(span, input, context, callState);
    } catch (error) {
      if (!handleError || isNextControlFlow(error)) {
        throw error;
      }

      let handled: void | ActionFailure<any>;

      try {
        const mutationId = readMutationId(context);
        handled = await handleError(error, { action: name, input, ...(mutationId ? { mutationId } : {}), ctx: callState.ctx });
      } catch (hookError) {
        console.error("[mutaflow] handleError threw", hookError);
        throw error;
      }

      if (isActionFailure(handled)) {
        // Audited as an error: the failure is only the answer to it.
        callState.handledError = true;
        return fail(span, handled);
      }

      throw error;
    }
  }

  return function flowContractAction(input: TInput, context?: ServerActionContext): Promise<TResult | ActionFailure<TInput>> {
    return traceServerAction(
      options.tracer,
      name,
      async (span) => {
        if (!audit) {
          return answer(span, input, context, { replayed: false });
        }

        const startedAt = Date.now();
        const callState: CallState = { replayed: false };
        const base = {
          action: name,
          ...(readMutationId(context) ? { mutationId: readMutationId(context) } : {}),
          at: new Date(startedAt).toISOString(),
          ...(typeof context?.traceparent === "string" ? { traceparent: context.traceparent } : {}),
          ...(audit.input ? { input: audit.input(input) } : {}),
        };

        try {
          const result = await answer(span, input, context, callState);
          const failed = isActionFailure(result);
          await writeAudit({
            ...base,
            ...(callState.actor !== undefined ? { actor: callState.actor } : {}),
            outcome: callState.handledError
              ? "error"
              : failed && !callState.unsent
                ? "failure"
                : callState.replayed
                  ? "replayed"
                  : "success",
            ...(failed && result.code ? { code: result.code } : {}),
            durationMs: Date.now() - startedAt,
          });
          return result;
        } catch (error) {
          await writeAudit({
            ...base,
            ...(callState.actor !== undefined ? { actor: callState.actor } : {}),
            outcome: "error",
            durationMs: Date.now() - startedAt,
          });
          throw error;
        }
      },
      { traceparent: context?.traceparent, continueTrace: options.continueTrace },
    );
  };
}

/**
 * Experimental. The server action of a `defineMutation` mutation.
 *
 * The input is validated with the mutation's schema first: a server action is
 * a public endpoint, and the form's validation can be skipped. Issues are
 * returned as an `ActionFailure` (code `"invalid_input"`) with field errors,
 * and the handler does not run. After the handler succeeds, the mutation's
 * contract is applied like `withFlowContract` does. With `output` in the
 * mutation, the client gets the schema's value, not what the handler returned.
 *
 * ```ts
 * "use server";
 * export const createTodoAction = createMutationAction(
 *   createTodo,
 *   async (input) => insertTodo(input.title),
 *   { revalidateTag, updateTag, revalidatePath },
 * );
 * ```
 */
export function createMutationAction<TInput, TResult, TCtx = undefined, TCode extends string = string>(
  mutation: Mutation<TInput, TResult, TCode>,
  /**
   * Gets the validated input, the context of the call (its `mutationId`, e.g.
   * for a saga), and what `ctx` resolved, e.g. the user.
   */
  handler: (
    input: TInput,
    context: ServerActionContext | undefined,
    ctx: TCtx,
  ) => Promise<TResult | ActionFailure<any, DeclaredCode<TCode> | MutaflowFailureCode>>,
  bindings: NextCacheBindings,
  options: FlowContractActionOptions<TInput, TCtx> = {},
): (input: TInput, context?: ServerActionContext) => Promise<TResult | ActionFailure<TInput, TCode | MutaflowFailureCode>> {
  const schema = mutation.input;
  const { precondition, authorize, ...contractOptions } = options;
  const expected = precondition?.expected ?? mutation.version?.read;
  const versioned = precondition && { ...precondition, ...(expected ? { expected } : {}) };
  // Without `ctx`, the context is passed only when the call has one.
  const callHandler = (input: TInput, context: ServerActionContext | undefined, ctx: TCtx) =>
    options.ctx
      ? handler(input, context, ctx)
      : context === undefined
        ? (handler as (input: TInput) => ReturnType<typeof handler>)(input)
        : (handler as (input: TInput, context: ServerActionContext) => ReturnType<typeof handler>)(input, context);
  // On the validated input: authorize, then precondition, then the handler.
  const guardedHandler = async (input: TInput, context: ServerActionContext | undefined, ctx: TCtx) =>
    (await runChecks({ authorize, precondition: versioned }, input, context, ctx)) ?? callHandler(input, context, ctx);

  async function validated(input: TInput, context: ServerActionContext | undefined, ctx: TCtx): Promise<TResult | ActionFailure<any>> {
    if (!schema) {
      return guardedHandler(input, context, ctx);
    }

    const result = await schema["~standard"].validate(input);

    if (result.issues) {
      const { fieldErrors, formErrors } = issuesToFormErrors(result.issues);

      return refuse(
        actionFailure<TInput>({
          code: "invalid_input",
          // Issue paths come from the schema of TInput, so they are input fields.
          fieldErrors: fieldErrors as ActionFailureInit<TInput>["fieldErrors"],
          formErrors,
        }),
      );
    }

    return guardedHandler(result.value, context, ctx);
  }

  return contractAction(mutation.contract, validated, bindings, { name: mutation.name, ...contractOptions }, mutation.output) as (
    input: TInput,
    context?: ServerActionContext,
  ) => Promise<TResult | ActionFailure<TInput, TCode | MutaflowFailureCode>>;
}

export type BatchActionOptions = {
  /** The most calls one batch may carry; a larger batch is refused. Default: 50. */
  maxItems?: number;
  /** Called when an action throws, with its name. The call is answered without the error message. */
  onError?: (error: unknown, name: string) => void | Promise<void>;
};

/**
 * The server action behind `createActionBatcher`: runs the calls of a batch
 * one after another, in order, each through its own action, so each keeps its
 * validation, precondition, idempotency and invalidations.
 *
 * ```ts
 * "use server";
 * export const todoBatch = createBatchAction({ renameTodo: renameTodoAction, toggleTodo: toggleTodoAction });
 * ```
 *
 * The calls are not one transaction: a failure of one does not undo the
 * others. Names not in the map are answered with `actionFailure` code
 * `"unknown_action"`.
 */
export function createBatchAction(
  actions: Record<string, (input: any, context?: ServerActionContext) => Promise<unknown>>,
  options: BatchActionOptions = {},
): BatchAction {
  const maxItems = options.maxItems ?? 50;

  return async function batchAction(items) {
    if (!Array.isArray(items) || items.length > maxItems) {
      throw new Error(`A batch carries at most ${maxItems} calls.`);
    }

    const results: BatchItemResult[] = [];

    for (const item of items) {
      const action = item && typeof item.name === "string" && Object.hasOwn(actions, item.name) ? actions[item.name] : undefined;

      if (!action) {
        results.push({ ok: true, value: actionFailure({ code: "unknown_action", message: "This action is not part of the batch." }) });
        continue;
      }

      try {
        results.push({ ok: true, value: await action(item.input, item.context) });
      } catch (error) {
        await options.onError?.(error, item.name);
        results.push({ ok: false, error: "The action failed." });
      }
    }

    return results;
  };
}
