/**
 * A failure protocol for Server Actions.
 *
 * In production, Next.js replaces the message of an error thrown by a Server
 * Action with a generic one, so field errors and business messages never reach
 * the client. A Server Action can instead return `actionFailure(...)`, a plain
 * serializable object, or throw `FlowActionError` inside `withActionFailures` /
 * `withFlowContract`, which turn it into that object. `runFlow` turns it back
 * into a `FlowActionError` on the client.
 *
 * This module has no directive, so both server and client code can import it.
 */
import type { FormFieldName } from "../types.js";

export const ACTION_FAILURE_KIND = "mutaflow.action-failure";

export type ActionFailure<TInput = unknown> = {
  kind: typeof ACTION_FAILURE_KIND;
  message: string;
  code?: string;
  fieldErrors: { [K in FormFieldName<TInput>]?: string[] };
  formErrors: string[];
};

export type ActionFailureInit<TInput = unknown> = {
  /** Defaults to the first form error, the first field error, or "Action failed". */
  message?: string;
  /** A machine-readable reason, e.g. "conflict" or "not_found". */
  code?: string;
  fieldErrors?: { [K in FormFieldName<TInput>]?: string[] };
  formErrors?: string[];
};

/** The success part of an action result. */
export type ActionResult<T> = Exclude<T, ActionFailure<any>>;

function firstMessage(init: ActionFailureInit<any>): string {
  if (init.message) {
    return init.message;
  }

  if (init.formErrors?.[0]) {
    return init.formErrors[0];
  }

  for (const messages of Object.values(init.fieldErrors ?? {}) as Array<string[] | undefined>) {
    if (messages?.[0]) {
      return messages[0];
    }
  }

  return "Action failed";
}

function normalize<TInput>(init: ActionFailureInit<TInput>): ActionFailure<TInput> {
  return {
    kind: ACTION_FAILURE_KIND,
    message: firstMessage(init),
    ...(init.code !== undefined ? { code: init.code } : {}),
    fieldErrors: { ...(init.fieldErrors ?? {}) } as ActionFailure<TInput>["fieldErrors"],
    formErrors: [...(init.formErrors ?? [])],
  };
}

/**
 * Builds the value a Server Action returns when it fails in an expected way.
 *
 * ```ts
 * if (await titleExists(input.title)) {
 *   return actionFailure<CreateTodoInput>({ code: "conflict", fieldErrors: { title: ["Already exists"] } });
 * }
 * ```
 */
export function actionFailure<TInput = unknown>(init: ActionFailureInit<TInput> = {}): ActionFailure<TInput> {
  return normalize(init);
}

export function isActionFailure(value: unknown): value is ActionFailure<any> {
  return Boolean(value)
    && typeof value === "object"
    && (value as { kind?: unknown }).kind === ACTION_FAILURE_KIND;
}

/**
 * An expected action failure. Throw it in a Server Action wrapped with
 * `withActionFailures` or `withFlowContract`; on the client, `runFlow` reports
 * returned failures as this error. It is not retried.
 */
export class FlowActionError<TInput = unknown> extends Error {
  readonly code?: string;
  readonly fieldErrors: ActionFailure<TInput>["fieldErrors"];
  readonly formErrors: string[];

  constructor(init: ActionFailureInit<TInput> = {}) {
    const failure = normalize(init);
    super(failure.message);
    this.name = "FlowActionError";
    if (failure.code !== undefined) {
      this.code = failure.code;
    }
    this.fieldErrors = failure.fieldErrors;
    this.formErrors = failure.formErrors;
  }

  toFailure(): ActionFailure<TInput> {
    return normalize({
      message: this.message,
      code: this.code,
      fieldErrors: this.fieldErrors,
      formErrors: this.formErrors,
    });
  }
}

export function isFlowActionError(error: unknown): error is FlowActionError<any> {
  return error instanceof FlowActionError;
}

/** Throws `FlowActionError` for a failure and returns any other value unchanged. */
export function unwrapActionResult<T>(value: T): ActionResult<T> {
  if (isActionFailure(value)) {
    throw new FlowActionError(value);
  }

  return value as ActionResult<T>;
}

/**
 * Wraps a Server Action so that a thrown `FlowActionError` is returned as an
 * `ActionFailure` instead. Other errors are rethrown.
 */
export function withActionFailures<TArgs extends unknown[], TResult>(
  action: (...args: TArgs) => Promise<TResult>,
): (...args: TArgs) => Promise<TResult | ActionFailure<TArgs[0]>> {
  return async (...args: TArgs) => {
    try {
      return await action(...args);
    } catch (error) {
      if (isFlowActionError(error)) {
        return error.toFailure() as ActionFailure<TArgs[0]>;
      }

      throw error;
    }
  };
}
