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

/** A version of a record, as the app keeps it: a counter, an updated-at time, an ETag. */
export type MutationVersion = string | number;

/**
 * The record changed since the user loaded it: the mutation expected
 * `expectedVersion`, the server has `currentVersion` (`null` when the record
 * is gone) and, if the server sends it, the record as it is now.
 */
export type MutationConflict<TCurrent = unknown> = {
  expectedVersion: MutationVersion | null;
  currentVersion: MutationVersion | null;
  current?: TCurrent;
};

export type ActionFailure<TInput = unknown> = {
  kind: typeof ACTION_FAILURE_KIND;
  message: string;
  code?: string;
  fieldErrors: { [K in FormFieldName<TInput>]?: string[] };
  formErrors: string[];
  /** Set by `conflictFailure`: what the record looks like now. */
  conflict?: MutationConflict;
  /** For a failure that passes with time (code `"rate_limited"`): when to try again, in milliseconds. */
  retryAfterMs?: number;
};

export type ActionFailureInit<TInput = unknown> = {
  /** Defaults to the first form error, the first field error, or "Action failed". */
  message?: string;
  /** A machine-readable reason, e.g. "conflict" or "not_found". */
  code?: string;
  fieldErrors?: { [K in FormFieldName<TInput>]?: string[] };
  formErrors?: string[];
  conflict?: MutationConflict;
  retryAfterMs?: number;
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
    ...(init.conflict ? { conflict: { ...init.conflict } } : {}),
    ...(init.retryAfterMs !== undefined ? { retryAfterMs: init.retryAfterMs } : {}),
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

/**
 * The failure for a record that changed since the user loaded it (an
 * optimistic-locking conflict). Return it from a handler whose conditional
 * update found another version:
 *
 * ```ts
 * const updated = await db.todo.updateMany({ where: { id, version }, data: { title, version: version + 1 } });
 * if (updated.count === 0) {
 *   const current = await db.todo.findUnique({ where: { id } });
 *   return conflictFailure({ expectedVersion: version, currentVersion: current?.version ?? null, current });
 * }
 * ```
 *
 * On the client the flow fails with a `FlowActionError` whose `conflict` holds
 * the same data; `getConflict(error)` reads it.
 */
export function conflictFailure<TInput = unknown, TCurrent = unknown>(
  conflict: MutationConflict<TCurrent>,
  init: Omit<ActionFailureInit<TInput>, "conflict" | "code"> = {},
): ActionFailure<TInput> {
  return normalize({
    message: conflict.currentVersion === null
      ? "This record no longer exists."
      : "This record was changed by someone else.",
    ...init,
    code: "conflict",
    conflict,
  });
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
  /** Set when the server reported a conflict (`conflictFailure`). */
  readonly conflict?: MutationConflict;
  /** Set for a failure that passes with time, e.g. a rate limit. */
  readonly retryAfterMs?: number;

  constructor(init: ActionFailureInit<TInput> = {}) {
    const failure = normalize(init);
    super(failure.message);
    this.name = "FlowActionError";
    if (failure.code !== undefined) {
      this.code = failure.code;
    }
    this.fieldErrors = failure.fieldErrors;
    this.formErrors = failure.formErrors;
    if (failure.conflict) {
      this.conflict = failure.conflict;
    }
    if (failure.retryAfterMs !== undefined) {
      this.retryAfterMs = failure.retryAfterMs;
    }
  }

  toFailure(): ActionFailure<TInput> {
    return normalize({
      message: this.message,
      code: this.code,
      fieldErrors: this.fieldErrors,
      formErrors: this.formErrors,
      conflict: this.conflict,
      retryAfterMs: this.retryAfterMs,
    });
  }
}

/**
 * The conflict a flow failed with, or `undefined` for any other outcome:
 *
 * ```tsx
 * const conflict = getConflict<Todo>(rename.error);
 * if (conflict) return <ConflictDialog theirs={conflict.current} onKeepMine={() => rename.run(renameTodo.rebase(input, conflict))} />;
 * ```
 */
export function getConflict<TCurrent = unknown>(error: unknown): MutationConflict<TCurrent> | undefined {
  return error instanceof FlowActionError && error.conflict
    ? (error.conflict as MutationConflict<TCurrent>)
    : undefined;
}

export function isFlowActionError(error: unknown): error is FlowActionError<any> {
  return error instanceof FlowActionError;
}

/**
 * Throws `FlowActionError` for a failure and returns any other value unchanged.
 *
 * @deprecated since 0.8: use isActionFailure(value) and throw new FlowActionError(value). Removed from the public API in 1.0.
 */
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
