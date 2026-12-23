import { actionFailure, isActionFailure, type ActionFailure, type MutaflowFailureCode } from "./core/actionFailure.js";

// The declared codes of a mutation, not inferred from what the handler returns.
type DeclaredCode<T> = [T][T extends any ? 0 : never];
import { formDataToObject } from "./core/form.js";
import type { ServerActionContext } from "./next/adapters.js";
import type { Mutation } from "./next/mutation.js";
import { createMutationAction, type FlowContractActionOptions, type NextCacheBindings } from "./next/server/index.js";
import type { FlowActionContext } from "./types.js";

/**
 * Mutations over plain HTTP, for frameworks whose server code answers a Web
 * `Request` with a `Response`: React Router 7 actions and resource routes,
 * TanStack Start server routes, Remix, Hono, or a route handler in Next.js.
 *
 * The server half validates the input with the mutation's schema, checks the
 * precondition, runs the handler once per mutation id and applies the
 * contract, as `createMutationAction` does for a Next.js server action. The
 * client half sends the mutation id and trace context with each attempt, so
 * retries and the outbox stay idempotent.
 */

/** The header that carries the mutation id. */
export const MUTATION_ID_HEADER = "x-mutaflow-mutation-id";

/** The body of every answer of `createMutationHandler`. */
export type MutationResponseBody<TResult> = { ok: true; result: TResult } | { ok: false; failure: ActionFailure<any> };

/**
 * What `createMutationHandler` passes its handler besides the input: the
 * mutation id (`x-mutaflow-mutation-id`) and the W3C `traceparent`, when the
 * request has them.
 */
export type MutationHandlerContext = Partial<Pick<ServerActionContext, "mutationId" | "traceparent">>;

export type MutationHandlerOptions<TInput, TCtx = undefined> = Omit<FlowContractActionOptions<TInput, TCtx>, "ctx"> & {
  /**
   * Resolves what the checks and the handler need once per request, e.g. the
   * user from its cookie or `authorization` header:
   * `ctx: async (request) => ({ user: await userFrom(request) })`. As with
   * `createMutationAction`, the value is passed to `authorize`,
   * `rateLimit.key`, `idempotency.scope`, `precondition.current` and the
   * handler; an `ActionFailure` ends the request (code `"unauthorized"`
   * answers 401).
   */
  ctx?: (request: Request, context: MutationHandlerContext) => TCtx | ActionFailure<any> | Promise<TCtx | ActionFailure<any>>;
  /**
   * Called with the invalidations of a mutation that succeeded, e.g. to purge
   * a CDN or a server cache. Default: nothing. The page loads its data again
   * through the `refresh` option of `useOptimisticFlow` and `useFlowForm`.
   *
   * In a Next.js route handler, pass the functions from `next/cache`.
   * `updateTag` is not called: Next.js allows it only in Server Actions. For
   * read-your-own-writes the tag is revalidated with `{ expire: 0 }` instead.
   */
  cache?: NextCacheBindings;
  /**
   * Called when the handler throws. The response is a 500 without the error
   * message, which can hold internal details; log the error here.
   */
  onError?: (error: unknown, request: Request) => void | Promise<void>;
};

/** What a route gives its handler: a `Request`, or React Router's and TanStack Start's `{ request }`. */
export type MutationHandlerArgument = Request | { request: Request };

const FAILURE_STATUS: Record<string, number> = {
  invalid_input: 422,
  invalid_request: 400,
  conflict: 409,
  precondition_required: 428,
  idempotency_key_reused: 422,
  mutation_in_progress: 409,
  unauthorized: 401,
  forbidden: 403,
  rate_limited: 429,
  // The server's fault, but a 5xx would be retried or queued, and the change was made.
  invalid_output: 400,
};

function json(body: unknown, status: number, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

/** 4xx for a failure: an answer, so the client does not retry or queue it. */
function failureResponse(failure: ActionFailure<any>) {
  const body: MutationResponseBody<never> = { ok: false, failure };
  const headers: Record<string, string> =
    failure.retryAfterMs !== undefined ? { "retry-after": String(Math.max(1, Math.ceil(failure.retryAfterMs / 1000))) } : {};
  return json(body, FAILURE_STATUS[failure.code ?? ""] ?? 400, headers);
}

async function readInput(request: Request): Promise<{ input: unknown } | { failure: ActionFailure<any> }> {
  const type = request.headers.get("content-type") ?? "";

  try {
    if (type.includes("application/json")) {
      const body = (await request.json()) as unknown;

      if (!body || typeof body !== "object" || !("input" in body)) {
        return { failure: actionFailure({ code: "invalid_request", message: 'The body must be { "input": ... }.' }) };
      }

      return { input: (body as { input: unknown }).input };
    }

    if (type.includes("multipart/form-data") || type.includes("application/x-www-form-urlencoded")) {
      // A <form method="post">, e.g. React Router's <Form> without JavaScript.
      return { input: formDataToObject(await request.formData()) };
    }
  } catch {
    return { failure: actionFailure({ code: "invalid_request", message: "The body could not be read." }) };
  }

  return { failure: actionFailure({ code: "invalid_request", message: "Send JSON or form data." }) };
}

/**
 * The server half: answers a `POST` with the mutation's result.
 *
 * ```ts
 * // React Router 7: app/routes/api.todos.rename.ts
 * const handle = createMutationHandler(renameTodo, (input) => db.renameTodo(input), {
 *   idempotency: { store },
 *   precondition: { current: (input) => db.todoVersion(input.id) },
 * });
 * export const action = (args: Route.ActionArgs) => handle(args);
 *
 * // TanStack Start: src/routes/api/todos/rename.ts
 * export const Route = createFileRoute("/api/todos/rename")({
 *   server: { handlers: { POST: ({ request }) => handle(request) } },
 * });
 * ```
 *
 * The handler gets the input and, as with `createMutationAction`, the call's
 * context: the mutation id and trace context from the request headers.
 *
 * Answers: 200 `{ ok: true, result }`; a failure (`actionFailure`, invalid
 * input, a conflict) as 4xx `{ ok: false, failure }`, which the client
 * returns to the flow as an answer; 405 for other methods; 500 without
 * details when the handler throws.
 */
export function createMutationHandler<TInput, TResult, TCtx = undefined, TCode extends string = string>(
  mutation: Mutation<TInput, TResult, TCode>,
  handler: (
    input: TInput,
    context: MutationHandlerContext,
    ctx: TCtx,
  ) => Promise<TResult | ActionFailure<any, DeclaredCode<TCode> | MutaflowFailureCode>>,
  options: MutationHandlerOptions<TInput, TCtx> = {},
): (argument: MutationHandlerArgument) => Promise<Response> {
  const { cache = {}, onError, ctx: resolveCtx, ...actionOptions } = options;
  // A request to this handler is never a Server Action, the only place Next.js allows updateTag.
  const { updateTag: _serverActionsOnly, ...bindings } = cache;
  // The request of each call, found by the context object made for it below.
  const requests = new WeakMap<object, Request>();
  const action = createMutationAction(mutation, (input, context, ctx: TCtx) => handler(input, context ?? {}, ctx), bindings, {
    ...actionOptions,
    ...(resolveCtx ? { ctx: (context: ServerActionContext | undefined) => resolveCtx(requests.get(context!)!, context ?? {}) } : {}),
  });

  return async function mutationHandler(argument) {
    const request = argument instanceof Request ? argument : argument.request;

    if (request.method !== "POST") {
      return json({ ok: false, failure: actionFailure({ code: "method_not_allowed", message: "Use POST." }) }, 405, { allow: "POST" });
    }

    const read = await readInput(request);

    if ("failure" in read) {
      return failureResponse(read.failure);
    }

    const mutationId = request.headers.get(MUTATION_ID_HEADER);
    const traceparent = request.headers.get("traceparent");
    const context: Partial<ServerActionContext> = {
      ...(mutationId ? { mutationId } : {}),
      ...(traceparent ? { traceparent } : {}),
    };
    requests.set(context, request);

    try {
      const result = await action(read.input as TInput, context as ServerActionContext);

      if (isActionFailure(result)) {
        return failureResponse(result);
      }

      const body: MutationResponseBody<TResult> = { ok: true, result: result as TResult };
      return json(body, 200);
    } catch (error) {
      await onError?.(error, request);
      return json({ ok: false, error: "Internal error" }, 500);
    }
  };
}

/** A server error or a response that is not from `createMutationHandler`: no answer, so the flow may retry or queue the run. */
export class MutationHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "MutationHttpError";
    this.status = status;
  }
}

export type HttpActionOptions = {
  /** Default: the global `fetch`. */
  fetch?: typeof fetch;
  /** Extra headers, e.g. a CSRF token. A function is called for each attempt. */
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
  /** Default: `"same-origin"`. */
  credentials?: RequestCredentials;
};

/**
 * The client half: an action for a flow that posts to a `createMutationHandler` route.
 *
 * ```ts
 * export const renameTodoFlow = renameTodo.client(createHttpAction("/api/todos/rename"), {
 *   optimistic: optimistic.update({ ... }),
 * });
 * ```
 *
 * Each attempt sends the run's mutation id (`x-mutaflow-mutation-id`) and
 * `traceparent`, and the run's abort signal. A 4xx `{ ok: false, failure }`
 * is returned as the failure: the flow fails with a `FlowActionError` and
 * does not retry it. A network error or a 5xx is thrown: the flow retries it
 * and an outbox queues it.
 */
export function createHttpAction<TInput, TResult>(
  url: string | URL,
  options: HttpActionOptions = {},
): (input: TInput, context?: Partial<FlowActionContext>) => Promise<TResult | ActionFailure<TInput>> {
  return async function httpAction(input, context = {}) {
    const doFetch = options.fetch ?? globalThis.fetch;
    const extra = typeof options.headers === "function" ? await options.headers() : options.headers;
    const response = await doFetch(url, {
      method: "POST",
      credentials: options.credentials ?? "same-origin",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        ...extra,
        ...(context.mutationId ? { [MUTATION_ID_HEADER]: context.mutationId } : {}),
        ...(context.traceparent ? { traceparent: context.traceparent } : {}),
      },
      body: JSON.stringify({ input }),
      ...(context.signal ? { signal: context.signal } : {}),
    });

    let body: unknown;

    try {
      body = await response.json();
    } catch {
      body = undefined;
    }

    const answer = body as Partial<MutationResponseBody<TResult>> | undefined;

    if (response.ok && answer?.ok === true) {
      return answer.result as TResult;
    }

    if (response.status >= 400 && response.status < 500 && answer?.ok === false && isActionFailure(answer.failure)) {
      return answer.failure as ActionFailure<TInput>;
    }

    throw new MutationHttpError(response.status, `The mutation request failed with status ${response.status}.`);
  };
}
