import { FlowActionError, type MutationConflict } from "./actionFailure.js";
import { MutationSkippedError, type MutationSkipReason } from "./concurrency.js";
import type { MutationEvent } from "../types.js";

export type SerializedError = {
  name: string;
  message: string;
  stack?: string;
  cause?: unknown;
};

export type SerializedMutationEvent = Omit<MutationEvent, "input" | "result" | "error"> & {
  input?: unknown;
  result?: unknown;
  error?: SerializedError | unknown;
};

export type SerializeMutationEventOptions = {
  /** Include `input`. Off by default: inputs often hold user data. */
  includeInput?: boolean;
  /** Include `result`. Off by default for the same reason. */
  includeResult?: boolean;
  /** Include error stacks. On by default. */
  includeStack?: boolean;
};

const MAX_DEPTH = 8;

function toJsonSafe(value: unknown, includeStack: boolean, seen: WeakSet<object>, depth: number): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }

  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }

  if (typeof value === "bigint") {
    return value.toString();
  }

  if (typeof value === "undefined" || typeof value === "function" || typeof value === "symbol") {
    return undefined;
  }

  if (seen.has(value) || depth >= MAX_DEPTH) {
    return "[Circular]";
  }

  seen.add(value);

  try {
    if (value instanceof Error) {
      return serializeError(value, includeStack, seen, depth);
    }

    if (value instanceof Date) {
      return value.toISOString();
    }

    if (Array.isArray(value)) {
      return value.map((item) => toJsonSafe(item, includeStack, seen, depth + 1) ?? null);
    }

    if (value instanceof Map) {
      return Object.fromEntries(
        [...value.entries()].map(([key, item]) => [String(key), toJsonSafe(item, includeStack, seen, depth + 1)]),
      );
    }

    if (value instanceof Set) {
      return [...value].map((item) => toJsonSafe(item, includeStack, seen, depth + 1) ?? null);
    }

    const output: Record<string, unknown> = {};

    for (const [key, item] of Object.entries(value)) {
      const safe = toJsonSafe(item, includeStack, seen, depth + 1);

      if (safe !== undefined) {
        output[key] = safe;
      }
    }

    return output;
  } finally {
    seen.delete(value);
  }
}

function serializeError(error: Error, includeStack: boolean, seen: WeakSet<object>, depth: number): SerializedError {
  const serialized: SerializedError & Record<string, unknown> = {
    name: error.name,
    message: error.message,
  };

  if (includeStack && error.stack) {
    serialized.stack = error.stack;
  }

  if (error.cause !== undefined) {
    serialized.cause = toJsonSafe(error.cause, includeStack, seen, depth + 1);
  }

  // Own enumerable fields such as `code`, `status` or a next-safe-action `kind`.
  for (const [key, item] of Object.entries(error)) {
    if (!(key in serialized)) {
      const safe = toJsonSafe(item, includeStack, seen, depth + 1);

      if (safe !== undefined) {
        serialized[key] = safe;
      }
    }
  }

  return serialized;
}

/**
 * Turns an event into a JSON-safe object for logs, exporters and devtools.
 * Errors keep their name, message, stack and cause (`JSON.stringify` drops them),
 * and circular references are replaced. `input` and `result` are left out unless asked for.
 */
export function serializeMutationEvent(
  event: MutationEvent,
  options: SerializeMutationEventOptions = {},
): SerializedMutationEvent {
  const { includeInput = false, includeResult = false, includeStack = true } = options;
  const { input, result, error, ...rest } = event;
  const seen = new WeakSet<object>();

  const serialized = toJsonSafe(rest, includeStack, seen, 0) as SerializedMutationEvent;

  if (includeInput && input !== undefined) {
    serialized.input = toJsonSafe(input, includeStack, seen, 0);
  }

  if (includeResult && result !== undefined) {
    serialized.result = toJsonSafe(result, includeStack, seen, 0);
  }

  if (error !== undefined) {
    serialized.error = toJsonSafe(error, includeStack, seen, 0);
  }

  return serialized;
}

/**
 * Turns an error that `serializeMutationEvent` made plain data back into an
 * error. The classes mutaflow checks (MutationSkippedError, FlowActionError
 * with its conflict, AbortError) get their class back; others become an Error
 * with the same name and message.
 */
export function reviveMutationError(error: unknown): unknown {
  if (!error || typeof error !== "object") {
    return error;
  }

  const data = error as {
    name?: string;
    message?: string;
    reason?: string;
    key?: string;
    code?: string;
    fieldErrors?: Record<string, string[]>;
    formErrors?: string[];
    conflict?: MutationConflict;
    retryAfterMs?: number;
  };

  if (data.name === "MutationSkippedError") {
    return new MutationSkippedError((data.reason ?? "busy") as MutationSkipReason, data.key ?? "*");
  }

  if (data.name === "FlowActionError") {
    return new FlowActionError({
      message: data.message,
      code: data.code,
      fieldErrors: data.fieldErrors,
      formErrors: data.formErrors,
      conflict: data.conflict,
      ...(typeof data.retryAfterMs === "number" ? { retryAfterMs: data.retryAfterMs } : {}),
    });
  }

  const revived = new Error(data.message ?? "Error");
  revived.name = data.name ?? "Error";
  return revived;
}
