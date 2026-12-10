import type {
  FlowActionAdapter,
  FlowActionContext,
  NextSafeActionAdapterOptions,
  NextSafeActionErrorKind,
  NextSafeActionLike,
  NextSafeActionResult,
} from "../types.js";

function getNextSafeActionErrorKind<TResult>(result: NextSafeActionResult<TResult>): NextSafeActionErrorKind {
  if (result.serverError) {
    return "server";
  }

  if (result.validationErrors) {
    return "validation";
  }

  return "missing-data";
}

function getNextSafeActionErrorMessage(kind: NextSafeActionErrorKind): string {
  switch (kind) {
    case "server":
      return "next-safe-action server error";
    case "validation":
      return "next-safe-action validation error";
    default:
      return "next-safe-action returned no data";
  }
}

export class NextSafeActionError extends Error {
  constructor(
    message: string,
    public readonly details: NextSafeActionResult<unknown>,
    public readonly kind: NextSafeActionErrorKind,
  ) {
    super(message);
    this.name = "NextSafeActionError";
  }
}

export function isNextSafeActionError(error: unknown): error is NextSafeActionError {
  return error instanceof NextSafeActionError;
}

/**
 * Serializable subset of the flow context that can cross the Server Action boundary.
 * `AbortSignal` is intentionally excluded: React cannot serialize it as a Server Action argument.
 */
export type ServerActionContext = Pick<FlowActionContext, "flowId" | "mutationId" | "traceparent" | "attempt">;

export type ServerActionAdapterOptions = {
  name?: string;
  /**
   * Pass `{ flowId, mutationId, traceparent, attempt }` as the second
   * argument to the action. `withFlowContract` and `createMutationAction` read
   * `mutationId` for `idempotency` and `traceparent` for `tracer`.
   * Off by default so that the action is called exactly like `action(input)`.
   */
  forwardContext?: boolean;
};

export function createServerActionAdapter<TInput, TResult>(
  action: (input: TInput, context?: ServerActionContext) => Promise<TResult>,
  options: ServerActionAdapterOptions = {},
): FlowActionAdapter<TInput, TResult> {
  return {
    kind: "next.server-action",
    name: options.name || action.name || "serverAction",
    run: (input, context) =>
      options.forwardContext
        ? action(input, {
            flowId: context.flowId,
            mutationId: context.mutationId,
            ...(context.traceparent ? { traceparent: context.traceparent } : {}),
            attempt: context.attempt,
          })
        : action(input),
  };
}

export function createNextSafeActionAdapter<TInput, TResult>(
  action: NextSafeActionLike<TInput, TResult>,
  options: NextSafeActionAdapterOptions = {},
): FlowActionAdapter<TInput, TResult> {
  return {
    kind: "next-safe-action",
    name: options.name || action.name || "nextSafeAction",
    async run(input) {
      const result = await action(input);

      if (result.serverError || result.validationErrors || typeof result.data === "undefined") {
        const kind = getNextSafeActionErrorKind(result);
        throw new NextSafeActionError(getNextSafeActionErrorMessage(kind), result, kind);
      }

      return result.data;
    },
  };
}
