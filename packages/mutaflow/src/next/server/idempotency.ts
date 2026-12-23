/**
 * A record of one mutation id. `pending` while the first call runs, `done`
 * once it succeeded; its `result` is the `invalid_output` failure when the
 * change was made but the result could not be sent. `fingerprint` is the input of the call that claimed the
 * id, so a reused id with another input is not answered with a wrong result.
 */
export type IdempotencyRecord = { state: "pending"; fingerprint: string } | { state: "done"; fingerprint: string; result: unknown };

/**
 * Where `idempotency` keeps the results of mutations by id. Implement it over
 * Redis or a database table in production; `claim` must be atomic across
 * server instances (e.g. Redis `SET key value NX PX ttl`, or an insert into a
 * table with the key as primary key).
 */
export type IdempotencyStore = {
  /**
   * Claims the key for a call that is about to run. Returns `undefined` when
   * this call claimed it, or the record that is already there.
   */
  claim(key: string, fingerprint: string, ttlMs: number): Promise<IdempotencyRecord | undefined>;
  /** Reads the record of a key, if any. */
  get(key: string): Promise<IdempotencyRecord | undefined>;
  /** Stores the result of a call that succeeded. */
  complete(key: string, record: Extract<IdempotencyRecord, { state: "done" }>, ttlMs: number): Promise<void>;
  /** Frees the key after a call that failed, so that a retry runs again. */
  release(key: string): Promise<void>;
};

export type IdempotencyOptions<TInput = unknown, TCtx = undefined> = {
  store: IdempotencyStore;
  /** How long a result is kept. Default: 24 hours. */
  ttlMs?: number;
  /**
   * Part of the key next to the mutation name and id, usually the user:
   * `scope: async () => (await auth()).userId`, or with `ctx`:
   * `scope: (input, { user }) => user.id`. Without it, anyone who knows a
   * mutation id gets its result.
   */
  scope?: (input: TInput, ctx: TCtx) => string | Promise<string>;
  /**
   * How long a retry waits for the first call with the same id to finish
   * before it gives up with an `ActionFailure` (code `"mutation_in_progress"`).
   * Default: 10 seconds.
   */
  waitMs?: number;
  /**
   * How long the id stays claimed while the first call runs. If the server
   * dies mid-call, or the store fails before the result is stored, retries
   * get `"mutation_in_progress"` until this passes, then run the handler
   * again. Keep it longer than your slowest call (and your platform's
   * function timeout). Default: 5 minutes, at most `ttlMs`.
   */
  pendingTtlMs?: number;
};

type Entry = { record: IdempotencyRecord; expiresAt: number };

/**
 * An `IdempotencyStore` in memory: for development, tests and single-instance
 * servers. It is lost on restart and not shared between instances.
 */
export function createMemoryIdempotencyStore(options: { now?: () => number } = {}): IdempotencyStore & { size(): number } {
  const now = options.now ?? Date.now;
  const entries = new Map<string, Entry>();

  function read(key: string): IdempotencyRecord | undefined {
    const entry = entries.get(key);

    if (entry && entry.expiresAt <= now()) {
      entries.delete(key);
      return undefined;
    }

    return entry?.record;
  }

  return {
    async claim(key, fingerprint, ttlMs) {
      const existing = read(key);

      if (existing) {
        return existing;
      }

      entries.set(key, { record: { state: "pending", fingerprint }, expiresAt: now() + ttlMs });
      return undefined;
    },
    async get(key) {
      return read(key);
    },
    async complete(key, record, ttlMs) {
      entries.set(key, { record, expiresAt: now() + ttlMs });
    },
    async release(key) {
      entries.delete(key);
    },
    size() {
      return entries.size;
    },
  };
}

/** JSON with sorted object keys, so that `{ a, b }` and `{ b, a }` match. */
export function fingerprintInput(input: unknown): string {
  return (
    JSON.stringify(input, (_key, value: unknown) => {
      if (value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype) {
        return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
      }

      return value;
    }) ?? "undefined"
  );
}

const MAX_MUTATION_ID_LENGTH = 200;

/** The mutation id from the client, if it is usable as a key. */
export function readMutationId(context: unknown): string | undefined {
  if (!context || typeof context !== "object") {
    return undefined;
  }

  const id = (context as { mutationId?: unknown }).mutationId;
  return typeof id === "string" && id.length > 0 && id.length <= MAX_MUTATION_ID_LENGTH ? id : undefined;
}
