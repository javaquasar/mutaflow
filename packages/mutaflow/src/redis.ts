import type { RateLimiter } from "./next/server/guards.js";
import type { InvalidationMessage, InvalidationTransport } from "./realtime.js";
import type { SagaState, SagaStore } from "./saga.js";
import type { IdempotencyRecord, IdempotencyStore } from "./next/server/idempotency.js";

export type { IdempotencyRecord, IdempotencyStore } from "./next/server/idempotency.js";

/** Sends one Redis command, e.g. `["SET", key, value, "NX", "PX", "60000"]`, and returns its reply. */
export type RedisCommand = (args: [string, ...string[]]) => Promise<unknown>;

/** An [ioredis](https://github.com/redis/ioredis) client, `Redis` or `Cluster`. */
export type IoRedisLike = {
  call: (command: string, ...args: string[]) => Promise<unknown>;
};

/**
 * A [node-redis](https://github.com/redis/node-redis) client (`createClient()`), v4 or later. A cluster
 * client sends commands with a key first: pass `(args) => cluster.sendCommand(args[1], false, args)`.
 */
export type NodeRedisLike = {
  sendCommand: (args: string[]) => Promise<unknown>;
};

/**
 * A Redis client for `createRedisIdempotencyStore`: ioredis, node-redis, or a
 * `RedisCommand` function for any other client that can send a raw command.
 */
export type RedisClientLike = IoRedisLike | NodeRedisLike | RedisCommand;

/** Turns records into strings and back. `superjson` fits: `{ stringify: superjson.stringify, parse: superjson.parse }`. */
export type RedisSerializer = {
  stringify(value: unknown): string;
  parse(text: string): unknown;
};

export type RedisIdempotencyStoreOptions = {
  /** Put in front of every key, e.g. `"myapp:"`. Keys already start with `mutaflow:<mutation name>:`. */
  prefix?: string;
  /**
   * How results are stored. Default: JSON, which turns a `Date` into a string
   * and drops `undefined`; a replayed result then differs from the first one.
   * Pass `superjson` (or return plain JSON from mutations) if that matters.
   */
  serializer?: RedisSerializer;
};

function toCommand(client: RedisClientLike): RedisCommand {
  // Not `{ command }`: ioredis and node-redis clients have a `command` method, Redis COMMAND.
  if (typeof client === "function") {
    return client;
  }

  // ioredis also has a `sendCommand`, with another signature: check `call` first.
  if ("call" in client && typeof client.call === "function") {
    const io = client;
    return ([command, ...args]) => io.call(command, ...args);
  }

  if ("sendCommand" in client && typeof client.sendCommand === "function") {
    const node = client;
    return (args) => node.sendCommand(args);
  }

  throw new TypeError("createRedisIdempotencyStore: pass an ioredis or node-redis client, or a function (args) => Promise<reply>.");
}

function replyText(reply: unknown): string | undefined {
  if (reply === null || reply === undefined) {
    return undefined;
  }

  if (typeof reply === "string") {
    return reply;
  }

  // Clients configured to return buffers.
  if (reply instanceof Uint8Array) {
    return new TextDecoder().decode(reply);
  }

  throw new TypeError(`createRedisIdempotencyStore: unexpected Redis reply ${typeof reply}.`);
}

function isRecord(value: unknown): value is IdempotencyRecord {
  if (!value || typeof value !== "object") {
    return false;
  }

  const record = value as { state?: unknown; fingerprint?: unknown };
  return (record.state === "pending" || record.state === "done") && typeof record.fingerprint === "string";
}

function ttl(ttlMs: number): string {
  if (!Number.isFinite(ttlMs) || ttlMs < 1) {
    throw new RangeError(`createRedisIdempotencyStore: ttlMs must be a positive number, got ${ttlMs}.`);
  }

  return String(Math.ceil(ttlMs));
}

/** How many times `claim` retries when the key it found expires before it reads it. */
const CLAIM_ATTEMPTS = 5;

/**
 * An `IdempotencyStore` in Redis, shared by every server instance. `claim` is
 * `SET key value NX PX ttl`, which Redis runs atomically, so of two requests
 * with the same mutation id only one runs the mutation.
 *
 * ```ts
 * import Redis from "ioredis";
 * import { createRedisIdempotencyStore } from "mutaflow/redis";
 *
 * export const idempotencyStore = createRedisIdempotencyStore(new Redis(redisUrl));
 * ```
 *
 * The package does not depend on a Redis client: pass the one your app uses.
 */
export function createRedisIdempotencyStore(client: RedisClientLike, options: RedisIdempotencyStoreOptions = {}): IdempotencyStore {
  const command = toCommand(client);
  const prefix = options.prefix ?? "";
  const serializer = options.serializer ?? JSON;

  function decode(key: string, text: string | undefined): IdempotencyRecord | undefined {
    if (text === undefined) {
      return undefined;
    }

    let value: unknown;

    try {
      value = serializer.parse(text);
    } catch (error) {
      throw new Error(`createRedisIdempotencyStore: cannot parse the record at ${prefix}${key}.`, { cause: error });
    }

    if (!isRecord(value)) {
      throw new Error(`createRedisIdempotencyStore: ${prefix}${key} does not hold a mutaflow idempotency record.`);
    }

    return value;
  }

  async function get(key: string) {
    return decode(key, replyText(await command(["GET", prefix + key])));
  }

  return {
    async claim(key, fingerprint, ttlMs) {
      const value = serializer.stringify({ state: "pending", fingerprint } satisfies IdempotencyRecord);

      for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt += 1) {
        const reply = await command(["SET", prefix + key, value, "NX", "PX", ttl(ttlMs)]);

        if (replyText(reply) === "OK") {
          return undefined;
        }

        const existing = await get(key);

        if (existing) {
          return existing;
        }
        // The key expired or was released between SET and GET: try again.
      }

      throw new Error(`createRedisIdempotencyStore: could not claim ${prefix}${key}; it keeps changing.`);
    },
    get,
    async complete(key, record, ttlMs) {
      await command(["SET", prefix + key, serializer.stringify(record), "PX", ttl(ttlMs)]);
    },
    async release(key) {
      await command(["DEL", prefix + key]);
    },
  };
}

export type RedisSagaStoreOptions = {
  /** Put in front of every key, e.g. `"myapp:"`. Keys already start with `mutaflow:saga:<saga name>:`. */
  prefix?: string;
  /** How progress is stored. Default: JSON. */
  serializer?: RedisSerializer;
};

/**
 * Keeps the progress of sagas (`createSagaRunner` from `mutaflow/saga`) in
 * Redis, so a retry on another server instance goes on where the last call
 * stopped. Takes the same clients as `createRedisIdempotencyStore`.
 */
export function createRedisSagaStore(client: RedisClientLike, options: RedisSagaStoreOptions = {}): SagaStore {
  const command = toCommand(client);
  const prefix = options.prefix ?? "";
  const serializer = options.serializer ?? JSON;

  return {
    async get(key) {
      const text = replyText(await command(["GET", `${prefix}${key}`]));
      return text === undefined ? undefined : (serializer.parse(text) as SagaState);
    },
    async set(key, state, ttlMs) {
      await command(["SET", `${prefix}${key}`, serializer.stringify(state), "PX", ttl(ttlMs)]);
    },
  };
}

// Counts a call and starts the window on the first one, atomically.
const RATE_LIMIT_SCRIPT = `local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) ttl = tonumber(ARGV[1]) end
return {count, ttl}`;

function replyNumber(reply: unknown): number {
  const value = typeof reply === "number" ? reply : Number(replyText(reply));

  if (!Number.isFinite(value)) {
    throw new TypeError(`createRedisRateLimiter: unexpected Redis reply ${String(reply)}.`);
  }

  return value;
}

/**
 * A rate limiter in Redis, shared by every server instance: fixed windows,
 * counted with one atomic script (`INCR` and `PEXPIRE`). For `rateLimit` on
 * `createMutationAction`. Takes the same clients as `createRedisIdempotencyStore`.
 */
export function createRedisRateLimiter(client: RedisClientLike, options: { prefix?: string } = {}): RateLimiter {
  const command = toCommand(client);
  const prefix = options.prefix ?? "";

  return {
    async hit(key, limit, windowMs) {
      const reply = await command(["EVAL", RATE_LIMIT_SCRIPT, "1", `${prefix}${key}`, ttl(windowMs)]);

      if (!Array.isArray(reply) || reply.length < 2) {
        throw new TypeError("createRedisRateLimiter: unexpected reply from the rate limit script.");
      }

      const count = replyNumber(reply[0]);
      return {
        allowed: count <= limit,
        remaining: Math.max(0, limit - count),
        retryAfterMs: Math.max(0, replyNumber(reply[1])),
      };
    },
  };
}

/**
 * Subscribes a Redis connection to a channel; returns a function that
 * unsubscribes. A connection in subscribe mode sends no other commands, so
 * use a connection of its own.
 *
 * Redis keeps no messages for a connection that is down. Call `onGap` when
 * the connection is back after a drop: the hub then tells browsers to
 * refresh, instead of leaving them without the invalidations they missed.
 * The transport waits until the channel delivers again before it does so.
 * Catch the promises of `subscribe` and `unsubscribe`: one that rejects
 * while Redis is down would otherwise stop the Node process.
 *
 * ```ts
 * // ioredis
 * const subscriber = new Redis(redisUrl);
 * const subscribe: RedisSubscribe = (channel, listener, onGap) => {
 *   const onMessage = (from: string, text: string) => { if (from === channel) listener(text); };
 *   let dropped = false;
 *   const onClose = () => { dropped = true; };
 *   const onReady = () => { if (dropped) { dropped = false; onGap(); } };
 *   subscriber.on("message", onMessage).on("close", onClose).on("ready", onReady);
 *   subscriber.subscribe(channel).catch(() => {});
 *   return () => {
 *     subscriber.off("message", onMessage).off("close", onClose).off("ready", onReady);
 *     subscriber.unsubscribe(channel).catch(() => {});
 *   };
 * };
 *
 * // node-redis
 * const subscriber = client.duplicate();
 * await subscriber.connect();
 * const subscribe: RedisSubscribe = (channel, listener, onGap) => {
 *   let dropped = false;
 *   const onDrop = () => { dropped = true; };
 *   const onReady = () => { if (dropped) { dropped = false; onGap(); } };
 *   subscriber.on("reconnecting", onDrop).on("ready", onReady);
 *   subscriber.subscribe(channel, listener).catch(() => {});
 *   return () => {
 *     subscriber.off("reconnecting", onDrop).off("ready", onReady);
 *     subscriber.unsubscribe(channel, listener).catch(() => {});
 *   };
 * };
 * ```
 */
export type RedisSubscribe = (channel: string, listener: (text: string) => void, onGap: () => void) => () => void;

/** Starts the text a subscriber publishes to see that its own subscription is live. Not JSON: other readers skip it. */
const PROBE = "mutaflow:probe:";
const PROBE_TIMEOUT_MS = 5000;

/**
 * Carries the invalidations of `createInvalidationHub` (`mutaflow/realtime`)
 * between server instances with Redis pub/sub: `PUBLISH` on one instance,
 * every subscribed instance streams the message to its browsers.
 *
 * SUBSCRIBE takes a moment, and what is published before it is lost. So after
 * subscribing, and after each `onGap`, the transport publishes a probe on the
 * channel until it comes back, and only then reports the gap: browsers that
 * refresh then miss nothing.
 */
export function createRedisInvalidationTransport(
  client: RedisClientLike,
  subscribe: RedisSubscribe,
  options: { channel?: string; serializer?: RedisSerializer } = {},
): InvalidationTransport {
  const command = toCommand(client);
  const channel = options.channel ?? "mutaflow:invalidations";
  const serializer = options.serializer ?? JSON;

  return {
    async publish(message) {
      await command(["PUBLISH", channel, serializer.stringify(message)]);
    },
    subscribe(listener, onGap) {
      const probe = `${PROBE}${Math.random().toString(36).slice(2)}`;
      let waiting = false;
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      /** The channel delivers (or did not in time): what was lost before this is lost for good. */
      const settle = () => {
        if (!waiting) return;
        waiting = false;
        clearTimeout(timer);
        onGap?.();
      };

      const confirm = () => {
        if (stopped) return;
        clearTimeout(timer);
        waiting = true;
        const deadline = Date.now() + PROBE_TIMEOUT_MS;
        let wait = 25;
        const attempt = () => {
          if (Date.now() >= deadline) {
            settle();
            return;
          }
          // Redis may be down: the next attempt, or the next onGap, tries again.
          command(["PUBLISH", channel, probe]).catch(() => {});
          wait *= 2;
          timer = setTimeout(attempt, Math.min(wait, Math.max(0, deadline - Date.now())));
          (timer as { unref?: () => void }).unref?.();
        };
        attempt();
      };

      const unsubscribe = subscribe(
        channel,
        (text) => {
          if (stopped) return;
          if (text.startsWith(PROBE)) {
            // Those of other instances are not for this one.
            if (text === probe) settle();
            return;
          }

          let message: InvalidationMessage;

          try {
            message = serializer.parse(text) as InvalidationMessage;
          } catch {
            return;
          }

          if (message && typeof message.id === "string" && Array.isArray(message.invalidations)) {
            // The channel delivers, so the gap ends before this message.
            settle();
            listener(message);
          }
        },
        confirm,
      );
      confirm();

      return () => {
        stopped = true;
        waiting = false;
        clearTimeout(timer);
        unsubscribe();
      };
    },
  };
}
