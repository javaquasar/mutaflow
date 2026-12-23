/** The outcome of one counted call. */
export type RateLimitResult = {
  allowed: boolean;
  /** Calls left in the window. */
  remaining: number;
  /** When the window ends, in milliseconds from now. */
  retryAfterMs: number;
};

/** Counts calls per key in fixed windows. Each method may be sync or async. */
export type RateLimiter = {
  hit(key: string, limit: number, windowMs: number): RateLimitResult | Promise<RateLimitResult>;
};

/** One line of the audit log: who called which mutation, and how it ended. No input unless you choose a part of it. */
export type AuditEntry = {
  /** The mutation or action name. */
  action: string;
  mutationId?: string;
  /**
   * `success`; `replayed` (a retry answered with the stored result); `failure`
   * (an `ActionFailure`, see `code`); `error` (the handler threw). An error
   * that `handleError` answered with a failure is still `error`, with that
   * failure's `code`. `success` with the code `"invalid_output"`: the change was
   * made, but its result did not match the mutation's `output` and was not sent.
   */
  outcome: "success" | "replayed" | "failure" | "error";
  code?: string;
  /** When the call started (ISO 8601). */
  at: string;
  durationMs: number;
  traceparent?: string;
  /** Who made the call: what `audit.actor` read from `ctx`, e.g. the user id. */
  actor?: string;
  /** What `audit.input` chose from the input, if set. */
  input?: unknown;
};

/**
 * A rate limiter in memory: for tests and a single server. With several
 * instances, use `createRedisRateLimiter` from `mutaflow/redis`.
 */
export function createMemoryRateLimiter(options: { now?: () => number } = {}): RateLimiter & { reset(): void } {
  const now = options.now ?? Date.now;
  const windows = new Map<string, { count: number; resetAt: number }>();

  return {
    hit(key, limit, windowMs) {
      const time = now();
      let window = windows.get(key);

      if (!window || window.resetAt <= time) {
        window = { count: 0, resetAt: time + windowMs };
        windows.set(key, window);
      }

      window.count += 1;

      return {
        allowed: window.count <= limit,
        remaining: Math.max(0, limit - window.count),
        retryAfterMs: Math.max(0, window.resetAt - time),
      };
    },
    reset() {
      windows.clear();
    },
  };
}
