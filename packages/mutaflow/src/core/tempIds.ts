/**
 * Temporary ids: an item created optimistically gets an id in the browser
 * (`createTempId()`), and the user can go on working with it before the
 * server answers. A run whose input holds a temporary id waits until the
 * run that creates it has the real id, and is sent with the real id.
 */

export type DependencyErrorReason = "failed" | "queued";

/**
 * A run waited for a temporary id that did not get its real id: the run that
 * creates it failed (`"failed"`), or was queued in an outbox (`"queued"`).
 */
export class DependencyError extends Error {
  readonly reason: DependencyErrorReason;
  readonly tempId: string;

  constructor(reason: DependencyErrorReason, tempId: string, cause?: unknown) {
    super(
      reason === "failed"
        ? `The change that creates ${tempId} failed, so this change cannot be saved.`
        : `The change that creates ${tempId} is waiting to be sent; this change waits with it.`,
      cause === undefined ? undefined : { cause },
    );
    this.name = "DependencyError";
    this.reason = reason;
    this.tempId = tempId;
  }
}

export function isDependencyError(error: unknown): error is DependencyError {
  return error instanceof DependencyError
    || (error instanceof Error && error.name === "DependencyError" && typeof (error as { tempId?: unknown }).tempId === "string");
}

type Waiter = { resolve: (id: string) => void; reject: (error: unknown) => void };

type TempIdState =
  | { status: "pending"; waiters: Set<Waiter> }
  | { status: "resolved"; id: string }
  | { status: "failed"; error: unknown }
  | { status: "queued" };

export type TempIdStatus = TempIdState["status"];

export type IdRegistry = {
  /** A new temporary id, e.g. `tmp_k2x9a7`. */
  create(prefix?: string): string;
  /** The real id of a temporary id that has one, else the id itself. */
  resolve(id: string): string;
  /** The state of a temporary id; undefined for ids no run creates. */
  status(id: string): TempIdStatus | undefined;
  /**
   * Called by a run that creates `tempId` when it starts.
   *
   * @deprecated since 0.8: use create, resolve, status and subscribe; runs and the outbox call this one. It leaves the public IdRegistry type in 1.0.
   */
  begin(tempId: string): void;
  /**
   * Called with the real id when the server created it.
   *
   * @deprecated since 0.8: use create, resolve, status and subscribe; runs and the outbox call this one. It leaves the public IdRegistry type in 1.0.
   */
  settle(tempId: string, realId: string): void;
  /**
   * Called when the run that creates `tempId` failed or was cancelled.
   *
   * @deprecated since 0.8: use create, resolve, status and subscribe; runs and the outbox call this one. It leaves the public IdRegistry type in 1.0.
   */
  fail(tempId: string, error: unknown): void;
  /**
   * Called when the run that creates `tempId` was queued in an outbox.
   *
   * @deprecated since 0.8: use create, resolve, status and subscribe; runs and the outbox call this one. It leaves the public IdRegistry type in 1.0.
   */
  queue(tempId: string): void;
  /**
   * Whether `value` holds a temporary id this registry knows, other than `except`.
   *
   * @deprecated since 0.8: use create, resolve, status and subscribe; runs and the outbox call this one. It leaves the public IdRegistry type in 1.0.
   */
  references(value: unknown, except?: string): boolean;
  /**
   * `value` with every temporary id replaced by its real id, waiting for the
   * runs that create them. Rejects with `DependencyError` when one fails or
   * is queued. `except` is left as it is: the id the run itself creates.
   *
   * @deprecated since 0.8: use create, resolve, status and subscribe; runs and the outbox call this one. It leaves the public IdRegistry type in 1.0.
   */
  rewrite<T>(value: T, signal?: AbortSignal, except?: string): Promise<T>;
  /**
   * `value` with the temporary ids that have a real id replaced, without waiting.
   *
   * @deprecated since 0.8: use create, resolve, status and subscribe; runs and the outbox call this one. It leaves the public IdRegistry type in 1.0.
   */
  rewriteKnown<T>(value: T): T;
  /** Called when a temporary id gets its real id. */
  subscribe(listener: (tempId: string, realId: string) => void): () => void;
};

const MAX_DEPTH = 32;

function isPlainContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  if (Array.isArray(value)) {
    return true;
  }

  if (!value || typeof value !== "object") {
    return false;
  }

  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Every string in plain objects and arrays, depth first. */
function collectStrings(value: unknown, into: Set<string>, depth = 0) {
  if (typeof value === "string") {
    into.add(value);
    return;
  }

  if (depth > MAX_DEPTH || !isPlainContainer(value)) {
    return;
  }

  for (const item of Array.isArray(value) ? value : Object.values(value)) {
    collectStrings(item, into, depth + 1);
  }
}

/** A copy of `value` with the strings in `replacements` replaced; the same value when none occurs. */
function replaceStrings<T>(value: T, replacements: Map<string, string>, depth = 0): T {
  if (typeof value === "string") {
    return (replacements.get(value) ?? value) as T;
  }

  if (depth > MAX_DEPTH || !isPlainContainer(value)) {
    return value;
  }

  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const replaced = replaceStrings(item, replacements, depth + 1);
      changed ||= replaced !== item;
      return replaced;
    });
    return (changed ? next : value) as T;
  }

  let changed = false;
  const next: Record<string, unknown> = {};

  for (const [key, item] of Object.entries(value)) {
    const replaced = replaceStrings(item, replacements, depth + 1);
    changed ||= replaced !== item;
    next[key] = replaced;
  }

  return (changed ? next : value) as T;
}

function randomPart() {
  return Math.random().toString(36).slice(2, 10);
}

/** A registry of temporary ids. Most apps use the default one, through `createTempId`. */
export function createIdRegistry(): IdRegistry {
  const states = new Map<string, TempIdState>();
  const listeners = new Set<(tempId: string, realId: string) => void>();

  function waitFor(tempId: string, signal?: AbortSignal): Promise<string> {
    const state = states.get(tempId);

    switch (state?.status) {
      case undefined:
        return Promise.resolve(tempId);
      case "resolved":
        return Promise.resolve(state.id);
      case "failed":
        return Promise.reject(new DependencyError("failed", tempId, state.error));
      case "queued":
        return Promise.reject(new DependencyError("queued", tempId));
      case "pending":
        break;
    }

    return new Promise<string>((resolve, reject) => {
      const onAbort = () => {
        state.waiters.delete(waiter);
        const error = new Error("Mutation cancelled");
        error.name = "AbortError";
        reject(error);
      };
      const waiter: Waiter = {
        resolve: (id) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(id);
        },
        reject: (error) => {
          signal?.removeEventListener("abort", onAbort);
          reject(error);
        },
      };

      if (signal?.aborted) {
        onAbort();
        return;
      }

      signal?.addEventListener("abort", onAbort, { once: true });
      state.waiters.add(waiter);
    });
  }

  function settleWaiters(tempId: string, next: TempIdState) {
    const previous = states.get(tempId);
    states.set(tempId, next);

    if (previous?.status !== "pending") {
      return;
    }

    for (const waiter of previous.waiters) {
      if (next.status === "resolved") {
        waiter.resolve(next.id);
      } else if (next.status === "failed") {
        waiter.reject(new DependencyError("failed", tempId, next.error));
      } else {
        waiter.reject(new DependencyError("queued", tempId));
      }
    }
  }

  function knownIn(value: unknown, except?: string): string[] {
    const strings = new Set<string>();
    collectStrings(value, strings);
    return [...strings].filter((item) => item !== except && states.has(item));
  }

  return {
    create(prefix = "tmp") {
      return `${prefix}_${randomPart()}${randomPart()}`;
    },

    resolve(id) {
      const state = states.get(id);
      return state?.status === "resolved" ? state.id : id;
    },

    status(id) {
      return states.get(id)?.status;
    },

    begin(tempId) {
      const state = states.get(tempId);

      if (state?.status === "pending" || state?.status === "resolved") {
        return;
      }

      states.set(tempId, { status: "pending", waiters: new Set() });
    },

    settle(tempId, realId) {
      settleWaiters(tempId, { status: "resolved", id: realId });

      for (const listener of listeners) {
        listener(tempId, realId);
      }
    },

    fail(tempId, error) {
      if (states.get(tempId)?.status !== "resolved") {
        settleWaiters(tempId, { status: "failed", error });
      }
    },

    queue(tempId) {
      if (states.get(tempId)?.status !== "resolved") {
        settleWaiters(tempId, { status: "queued" });
      }
    },

    references(value, except) {
      return knownIn(value, except).length > 0;
    },

    async rewrite(value, signal, except) {
      const tempIds = knownIn(value, except);

      if (tempIds.length === 0) {
        return value;
      }

      const realIds = await Promise.all(tempIds.map((tempId) => waitFor(tempId, signal)));
      return replaceStrings(value, new Map(tempIds.map((tempId, index) => [tempId, realIds[index]!])));
    },

    rewriteKnown(value) {
      const replacements = new Map<string, string>();

      for (const tempId of knownIn(value)) {
        const state = states.get(tempId);
        if (state?.status === "resolved") {
          replacements.set(tempId, state.id);
        }
      }

      return replacements.size > 0 ? replaceStrings(value, replacements) : value;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * The registry `runFlow` and the outbox use unless given another (`ids` option).
 *
 * @deprecated since 0.8: use createTempId, resolveTempId and useResolvedId, which use it. Removed from the public API in 1.0.
 */
export const defaultIdRegistry: IdRegistry = createIdRegistry();

/**
 * A new temporary id for an item created optimistically:
 *
 * ```ts
 * const id = createTempId();
 * create.run({ id, title });          // the flow has tempId: { from: (input) => input.id, to: (result) => result.id }
 * toggle.run({ id, done: true });     // waits for the real id, then is sent with it
 * ```
 */
export function createTempId(prefix?: string): string {
  return defaultIdRegistry.create(prefix);
}

/** The real id of a temporary id once the server created it, else the id itself (e.g. for links). */
export function resolveTempId(id: string): string {
  return defaultIdRegistry.resolve(id);
}
