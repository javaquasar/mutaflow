/**
 * Postgres: idempotency results, saga progress, rate limits and realtime
 * invalidations in tables of the database the app already has, shared by every server instance, with
 * no Redis to run. The package does not depend on a Postgres client: pass
 * `pg` (a `Pool` or `Client`), PGlite, or any client with
 * `query(text, values)`; for `postgres` (postgres.js), pass
 * `(text, values) => sql.unsafe(text, values)`.
 *
 * Create the tables once, in a migration (`postgresSchema()` prints the SQL)
 * or at start-up with `ensurePostgresSchema(db)`.
 */
import type { IdempotencyRecord, IdempotencyStore } from "./next/server/idempotency.js";
import type { RateLimiter } from "./next/server/guards.js";
import type { InvalidationLog, InvalidationLogPage, InvalidationMessage, InvalidationTransport } from "./realtime.js";
import type { SagaState, SagaStore } from "./saga.js";

export type { IdempotencyRecord, IdempotencyStore } from "./next/server/idempotency.js";

type Row = Record<string, unknown>;

/**
 * A Postgres client: an object with `query(text, values)` that resolves to
 * `{ rows }` (`pg`, PGlite, Neon, Vercel Postgres), or a function that
 * resolves to the rows (`(text, values) => sql.unsafe(text, values)` for postgres.js).
 */
export type PostgresClientLike =
  | { query(text: string, values?: unknown[]): Promise<{ rows: Row[] }> }
  | ((text: string, values?: unknown[]) => Promise<Row[] | { rows: Row[] }>);

/** The tables, by name. A name may have a schema: `"app.mutaflow_idempotency"`. */
export type PostgresTables = {
  /** Default: `mutaflow_idempotency`. */
  idempotency?: string;
  /** Default: `mutaflow_sagas`. */
  sagas?: string;
  /** Default: `mutaflow_rate_limits`. */
  rateLimits?: string;
  /** Default: `mutaflow_invalidations`. */
  invalidations?: string;
};

type Query = (text: string, values?: unknown[]) => Promise<Row[]>;

function toQuery(client: PostgresClientLike): Query {
  if (typeof client === "function") {
    return async (text, values) => {
      const reply = await client(text, values);
      return Array.isArray(reply) ? reply : reply.rows;
    };
  }

  return async (text, values) => (await client.query(text, values)).rows;
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;

/** Quotes a table name; refuses anything but plain identifiers, so names cannot carry SQL. */
function table(name: string): string {
  if (!IDENTIFIER.test(name)) {
    throw new TypeError(`mutaflow/postgres: "${name}" is not a valid table name (letters, digits and _, with an optional schema).`);
  }

  return name
    .split(".")
    .map((part) => `"${part}"`)
    .join(".");
}

function names(tables: PostgresTables = {}) {
  return {
    idempotency: table(tables.idempotency ?? "mutaflow_idempotency"),
    sagas: table(tables.sagas ?? "mutaflow_sagas"),
    rateLimits: table(tables.rateLimits ?? "mutaflow_rate_limits"),
    invalidations: table(tables.invalidations ?? "mutaflow_invalidations"),
  };
}

/** The name of an index on a table: unqualified, as Postgres creates it in the table's schema. */
function indexName(quotedTable: string, column = "expires_at"): string {
  const last = quotedTable.split(".").at(-1)!;
  return `${last.slice(0, -1)}_${column}"`;
}

const later = (param: string) => `clock_timestamp() + (${param}::double precision * interval '1 millisecond')`;

/**
 * The SQL that creates the tables, for a migration:
 *
 * ```ts
 * console.log(postgresSchema().join(";\n"));
 * ```
 */
export function postgresSchema(tables: PostgresTables = {}): string[] {
  const t = names(tables);
  return [
    `CREATE TABLE IF NOT EXISTS ${t.idempotency} (key text PRIMARY KEY, record text NOT NULL, expires_at timestamptz NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS ${indexName(t.idempotency)} ON ${t.idempotency} (expires_at)`,
    `CREATE TABLE IF NOT EXISTS ${t.sagas} (key text PRIMARY KEY, state text NOT NULL, expires_at timestamptz NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS ${indexName(t.sagas)} ON ${t.sagas} (expires_at)`,
    `CREATE TABLE IF NOT EXISTS ${t.rateLimits} (key text PRIMARY KEY, count integer NOT NULL, reset_at timestamptz NOT NULL)`,
    // txid: the transaction that wrote the row. Readers go by it, not by seq, so a
    // row that commits after a later one is still read (see createPostgresInvalidationLog).
    `CREATE TABLE IF NOT EXISTS ${t.invalidations} (seq bigserial PRIMARY KEY, txid xid8 NOT NULL DEFAULT pg_current_xact_id(), message text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp())`,
    `CREATE INDEX IF NOT EXISTS ${indexName(t.invalidations, "txid")} ON ${t.invalidations} (txid, seq)`,
    `CREATE INDEX IF NOT EXISTS ${indexName(t.invalidations, "created_at")} ON ${t.invalidations} (created_at)`,
  ];
}

/** The advisory lock servers take while they create the tables: any number no one else uses. */
const SCHEMA_LOCK = 7_120_613_020;

/**
 * Creates the tables if they do not exist. Safe to run at every start, also
 * of several servers at once: `CREATE TABLE IF NOT EXISTS` alone fails when
 * two sessions run it at the same moment, so they take turns.
 */
export async function ensurePostgresSchema(client: PostgresClientLike, tables: PostgresTables = {}): Promise<void> {
  const query = toQuery(client);

  // One statement, so that the lock and the work are on one connection of a pool.
  await query(`DO $mutaflow$ BEGIN
  PERFORM pg_advisory_xact_lock(${SCHEMA_LOCK});
  ${postgresSchema(tables).join(";\n  ")};
END $mutaflow$`);
}

export type PrunePostgresOptions = {
  /** How long invalidations are kept for clients that poll. Default: one hour. */
  invalidationsMaxAgeMs?: number;
};

/**
 * Deletes expired rows, and invalidations older than an hour. Expired rows
 * are ignored anyway; run this now and then (a cron job) to keep the tables
 * small. Returns how many it deleted.
 */
export async function prunePostgresStores(
  client: PostgresClientLike,
  tables: PostgresTables = {},
  options: PrunePostgresOptions = {},
): Promise<number> {
  const query = toQuery(client);
  const t = names(tables);
  let deleted = 0;

  for (const [name, column] of [
    [t.idempotency, "expires_at"],
    [t.sagas, "expires_at"],
    [t.rateLimits, "reset_at"],
  ] as const) {
    deleted += (await query(`DELETE FROM ${name} WHERE ${column} <= clock_timestamp() RETURNING 1 AS deleted`)).length;
  }

  deleted += (
    await query(`DELETE FROM ${t.invalidations} WHERE created_at <= ${later("$1")} RETURNING 1 AS deleted`, [
      -(options.invalidationsMaxAgeMs ?? 60 * 60 * 1000),
    ])
  ).length;

  return deleted;
}

export type PostgresSerializer = { stringify(value: unknown): string; parse(text: string): unknown };

export type PostgresStoreOptions = {
  tables?: PostgresTables;
  /** How records and saga states are written to text. Default: `JSON`. */
  serializer?: PostgresSerializer;
};

function isRecord(value: unknown): value is IdempotencyRecord {
  return (
    typeof value === "object" &&
    value !== null &&
    ((value as IdempotencyRecord).state === "pending" || (value as IdempotencyRecord).state === "done") &&
    typeof (value as IdempotencyRecord).fingerprint === "string"
  );
}

/** How many times `claim` retries when the row it found expires before it reads it. */
const CLAIM_ATTEMPTS = 5;

/**
 * An `IdempotencyStore` in a Postgres table, shared by every server instance.
 * `claim` is one `INSERT ... ON CONFLICT DO UPDATE ... WHERE expired`, which
 * Postgres runs atomically on the primary key, so of two requests with the
 * same mutation id only one runs the mutation.
 *
 * ```ts
 * import { Pool } from "pg";
 * import { createPostgresIdempotencyStore } from "mutaflow/postgres";
 *
 * export const idempotencyStore = createPostgresIdempotencyStore(new Pool({ connectionString }));
 * ```
 */
export function createPostgresIdempotencyStore(client: PostgresClientLike, options: PostgresStoreOptions = {}): IdempotencyStore {
  const query = toQuery(client);
  const t = names(options.tables).idempotency;
  const serializer = options.serializer ?? JSON;

  async function get(key: string): Promise<IdempotencyRecord | undefined> {
    const [row] = await query(`SELECT record FROM ${t} WHERE key = $1 AND expires_at > clock_timestamp()`, [key]);

    if (!row) {
      return undefined;
    }

    let value: unknown;
    try {
      value = serializer.parse(String(row.record));
    } catch (error) {
      throw new Error(`createPostgresIdempotencyStore: cannot parse the record of ${key}.`, { cause: error });
    }

    if (!isRecord(value)) {
      throw new Error(`createPostgresIdempotencyStore: the row of ${key} does not hold a mutaflow idempotency record.`);
    }

    return value;
  }

  return {
    async claim(key, fingerprint, ttlMs) {
      const record = serializer.stringify({ state: "pending", fingerprint } satisfies IdempotencyRecord);

      for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt += 1) {
        const claimed = await query(
          `INSERT INTO ${t} AS t (key, record, expires_at) VALUES ($1, $2, ${later("$3")})
           ON CONFLICT (key) DO UPDATE SET record = EXCLUDED.record, expires_at = EXCLUDED.expires_at
           WHERE t.expires_at <= clock_timestamp()
           RETURNING key`,
          [key, record, ttlMs],
        );

        if (claimed.length > 0) {
          return undefined;
        }

        const existing = await get(key);
        if (existing) {
          return existing;
        }
        // The row expired or was released between the two statements: try again.
      }

      throw new Error(`createPostgresIdempotencyStore: could not claim ${key}; it keeps changing.`);
    },

    get,

    async complete(key, record, ttlMs) {
      await query(
        `INSERT INTO ${t} AS t (key, record, expires_at) VALUES ($1, $2, ${later("$3")})
         ON CONFLICT (key) DO UPDATE SET record = EXCLUDED.record, expires_at = EXCLUDED.expires_at`,
        [key, serializer.stringify(record), ttlMs],
      );
    },

    async release(key) {
      await query(`DELETE FROM ${t} WHERE key = $1`, [key]);
    },
  };
}

/**
 * A `SagaStore` in a Postgres table: the progress of each saga run by
 * mutation id, so a retry on any instance goes on from the step it stopped at.
 */
export function createPostgresSagaStore(client: PostgresClientLike, options: PostgresStoreOptions = {}): SagaStore {
  const query = toQuery(client);
  const t = names(options.tables).sagas;
  const serializer = options.serializer ?? JSON;

  return {
    async get(key) {
      const [row] = await query(`SELECT state FROM ${t} WHERE key = $1 AND expires_at > clock_timestamp()`, [key]);
      return row ? (serializer.parse(String(row.state)) as SagaState) : undefined;
    },

    async set(key, state, ttlMs) {
      await query(
        `INSERT INTO ${t} (key, state, expires_at) VALUES ($1, $2, ${later("$3")})
         ON CONFLICT (key) DO UPDATE SET state = EXCLUDED.state, expires_at = EXCLUDED.expires_at`,
        [key, serializer.stringify(state), ttlMs],
      );
    },
  };
}

/**
 * A rate limiter in a Postgres table, shared by every server instance: fixed
 * windows, counted with one atomic upsert. For `rateLimit` on
 * `createMutationAction`.
 */
export function createPostgresRateLimiter(client: PostgresClientLike, options: { tables?: PostgresTables } = {}): RateLimiter {
  const query = toQuery(client);
  const t = names(options.tables).rateLimits;

  return {
    async hit(key, limit, windowMs) {
      const [row] = await query(
        `INSERT INTO ${t} AS t (key, count, reset_at) VALUES ($1, 1, ${later("$2")})
         ON CONFLICT (key) DO UPDATE SET
           count = CASE WHEN t.reset_at <= clock_timestamp() THEN 1 ELSE t.count + 1 END,
           reset_at = CASE WHEN t.reset_at <= clock_timestamp() THEN EXCLUDED.reset_at ELSE t.reset_at END
         RETURNING count, GREATEST(0, CEIL(EXTRACT(EPOCH FROM (reset_at - clock_timestamp())) * 1000)) AS retry_after_ms`,
        [key, windowMs],
      );

      if (!row) {
        throw new TypeError("createPostgresRateLimiter: the upsert returned no row.");
      }

      const count = Number(row.count);
      return {
        allowed: count <= limit,
        remaining: Math.max(0, limit - count),
        retryAfterMs: Math.max(0, Number(row.retry_after_ms)),
      };
    },
  };
}

/** @experimental Follows `mutaflow/realtime`, which may still change in a minor release. */
export type PostgresInvalidationLogOptions = {
  tables?: PostgresTables;
  /**
   * How long rows are kept: the `invalidationsMaxAgeMs` you give
   * `prunePostgresStores`. A client whose cursor is older gets a reset.
   * Default: one hour.
   */
  maxAgeMs?: number;
};

/** `txid.seq.time`: every row up to (txid, seq) was delivered, as of `time` (epoch ms). */
const CURSOR = /^(\d+)\.(\d+)\.(\d+)$/;

/**
 * Realtime invalidations in a Postgres table, for clients that poll: pass it
 * as `log` to `createInvalidationHub`, and serve `hub.pollResponse(request)`.
 * Works on serverless hosts, where no instance keeps a stream open.
 *
 * Rows are read in the order of the transactions that wrote them, and only
 * once every transaction before them has ended: a row numbered lower that
 * commits later is not skipped. A transaction left open for long (in any
 * session) holds messages back until it ends. `prunePostgresStores` deletes
 * rows older than an hour; a client away longer gets a reset.
 *
 * ```ts
 * const hub = createInvalidationHub({ log: createPostgresInvalidationLog(pool) });
 * export const GET = (request: Request) => hub.pollResponse(request);
 * ```
 *
 * @experimental Follows `mutaflow/realtime`, which may still change in a minor release.
 */
export function createPostgresInvalidationLog(client: PostgresClientLike, options: PostgresInvalidationLogOptions = {}): InvalidationLog {
  const query = toQuery(client);
  const t = names(options.tables).invalidations;
  const maxAgeMs = options.maxAgeMs ?? 60 * 60 * 1000;
  // Every transaction with an id below this one has ended: no row of theirs can still appear.
  const horizon = "pg_snapshot_xmin(pg_current_snapshot())";
  const clock = "(extract(epoch FROM clock_timestamp()) * 1000)::bigint::text";

  return {
    async append(message) {
      await query(`INSERT INTO ${t} (message) VALUES ($1)`, [JSON.stringify(message)]);
    },

    async read(after, limit): Promise<InvalidationLogPage> {
      const parsed = after === undefined ? undefined : CURSOR.exec(after);

      if (!parsed) {
        const [now] = await query(`SELECT ${horizon}::text AS horizon, ${clock} AS now`);
        return { messages: [], cursor: `${now!.horizon}.0.${now!.now}`, reset: after !== undefined };
      }

      const [, txid, seq, time] = parsed;
      const rows = await query(
        `WITH now AS (SELECT ${horizon} AS horizon, ${clock} AS now)
         SELECT now.horizon::text AS horizon, now.now, r.txid::text AS txid, r.seq::text AS seq, r.message
         FROM now LEFT JOIN LATERAL (
           SELECT txid, seq, message FROM ${t}
           WHERE (txid, seq) > ($1::xid8, $2::bigint) AND txid < now.horizon
           ORDER BY txid, seq LIMIT $3
         ) r ON true`,
        [txid, seq, limit],
      );
      const now = rows[0]!.now as string;
      const found = rows.filter((row) => row.seq !== null && row.seq !== undefined);
      // Rows after the cursor may have been pruned since it was given out.
      const reset = Number(now) - Number(time) >= maxAgeMs;
      const messages = found.flatMap((row) => {
        try {
          return [JSON.parse(row.message as string) as InvalidationMessage];
        } catch {
          return [];
        }
      });
      const last = found.at(-1);
      // A full page: go on from its last row. Otherwise everything below the horizon was read.
      const cursor = found.length === limit && last ? `${last.txid}.${last.seq}.${now}` : `${rows[0]!.horizon}.0.${now}`;

      return { messages, cursor, reset };
    },
  };
}

type Notification = { channel: string; payload?: string };

/**
 * A `pg` `Client` (not a `Pool`): a connection to LISTEN on.
 *
 * @experimental Follows `mutaflow/realtime`, which may still change in a minor release.
 */
export type PostgresListenClient = {
  query(text: string): Promise<unknown>;
  on(event: "notification", listener: (notification: Notification) => void): unknown;
  on(event: "error" | "end", listener: (error?: unknown) => void): unknown;
  removeListener(event: "notification", listener: (notification: Notification) => void): unknown;
  removeListener(event: "error" | "end", listener: (error?: unknown) => void): unknown;
  end?(): Promise<unknown> | unknown;
};

/**
 * Where to LISTEN:
 * - a function that opens a new connection, e.g. `async () => { const c = new pg.Client(url); await c.connect(); return c; }`:
 *   when the connection drops, the transport opens another one and reports a gap;
 * - one `pg` `Client`: when it drops, LISTEN stops (logged);
 * - PGlite (`listen(channel, callback)`).
 *
 * @experimental Follows `mutaflow/realtime`, which may still change in a minor release.
 */
export type PostgresListenerLike =
  | (() => Promise<PostgresListenClient>)
  | PostgresListenClient
  | { listen(channel: string, callback: (payload: string) => void): Promise<() => Promise<void> | void> };

/** @experimental Follows `mutaflow/realtime`, which may still change in a minor release. */
export type PostgresInvalidationTransportOptions = {
  /** The NOTIFY channel. Default: `mutaflow_invalidations`. */
  channel?: string;
  /** Waits before opening a new LISTEN connection: doubles from this, up to 30 s. Default: 1000 ms. */
  reconnectMs?: number;
};

/**
 * `pg` may emit "error" more than once for one lost connection (the server's
 * message, then the socket's), and Node ends the process on an "error" event
 * nobody listens to.
 */
const ignoreError = () => {};

const CHANNEL = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** NOTIFY payloads must be shorter than 8000 bytes; leave room for the encoding. */
const NOTIFY_LIMIT = 7900;
const byteLength = (text: string) => new TextEncoder().encode(text).length;

/**
 * The payloads for one message: itself, or, when it is too large, parts with
 * some of its invalidations each and ids `id#1`, `id#2`, ... Receivers apply
 * each part; together they invalidate the same.
 *
 * @experimental Follows `mutaflow/realtime`, which may still change in a minor release.
 */
export function splitForNotify(message: InvalidationMessage, limit = NOTIFY_LIMIT): string[] {
  const whole = JSON.stringify(message);
  if (byteLength(whole) < limit) return [whole];

  const parts: string[] = [];
  let batch: InvalidationMessage["invalidations"] = [];
  const encode = (invalidations: InvalidationMessage["invalidations"]) =>
    JSON.stringify({ ...message, id: `${message.id}#${parts.length + 1}`, invalidations });

  for (const entry of message.invalidations) {
    if (batch.length > 0 && byteLength(encode([...batch, entry])) >= limit) {
      parts.push(encode(batch));
      batch = [];
    }
    if (byteLength(encode([entry])) >= limit) {
      throw new RangeError(
        `createPostgresInvalidationTransport: one invalidation of ${message.action} is over the ${limit}-byte NOTIFY limit.`,
      );
    }
    batch.push(entry);
  }
  if (batch.length > 0) parts.push(encode(batch));
  return parts;
}

/**
 * Carries invalidations between server instances with Postgres
 * LISTEN/NOTIFY, for `createInvalidationHub({ transport })`: no Redis needed.
 * A message over NOTIFY's 8000-byte limit is sent in parts (`splitForNotify`).
 * `client` sends (any client, a pool too); `listener` is a connection kept
 * open to LISTEN on, so this suits long-running servers. Pass a function
 * that connects, so a dropped connection is replaced: the hub then tells its
 * clients to refresh, since messages sent meanwhile are lost.
 *
 * ```ts
 * const listen = async () => {
 *   const client = new pg.Client({ connectionString });
 *   await client.connect();
 *   return client;
 * };
 * const hub = createInvalidationHub({ transport: createPostgresInvalidationTransport(pool, listen) });
 * ```
 *
 * @experimental Follows `mutaflow/realtime`, which may still change in a minor release.
 */
export function createPostgresInvalidationTransport(
  client: PostgresClientLike,
  listener: PostgresListenerLike,
  options: PostgresInvalidationTransportOptions = {},
): InvalidationTransport {
  const query = toQuery(client);
  const channel = options.channel ?? "mutaflow_invalidations";
  const firstDelay = options.reconnectMs ?? 1000;
  if (!CHANNEL.test(channel)) {
    throw new TypeError(`createPostgresInvalidationTransport: "${channel}" is not a valid channel name.`);
  }

  const parse = (payload: string | undefined) => {
    try {
      return payload ? (JSON.parse(payload) as InvalidationMessage) : undefined;
    } catch {
      return undefined;
    }
  };

  return {
    async publish(message) {
      for (const part of splitForNotify(message)) {
        await query("SELECT pg_notify($1, $2)", [channel, part]);
      }
    },

    subscribe(deliver, onGap) {
      let stopped = false;
      const onPayload = (payload: string | undefined) => {
        const message = parse(payload);
        if (message && !stopped) deliver(message);
      };

      // PGlite: in the same process, it does not drop.
      if (typeof listener === "object" && "listen" in listener) {
        let unlisten: () => unknown = () => {};
        const ready = listener.listen(channel, onPayload).then((stop) => {
          unlisten = stop;
        });
        ready.catch((error: unknown) => console.error("[mutaflow] LISTEN failed", error));
        return () => {
          stopped = true;
          void ready.then(() => unlisten()).catch(() => {});
        };
      }

      const reconnects = typeof listener === "function";
      let current: { client: PostgresListenClient; detach(): void } | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let delay = firstDelay;

      const attach = async (connection: PostgresListenClient) => {
        let dropped = false;
        const onNotification = (notification: Notification) => {
          if (notification.channel === channel) onPayload(notification.payload);
        };
        const onDrop = (error?: unknown) => {
          if (dropped || stopped) return;
          dropped = true;
          connection.on("error", ignoreError);
          detach();
          current = undefined;
          onGap?.();
          if (reconnects) {
            void Promise.resolve(connection.end?.()).catch(ignoreError);
            console.warn("[mutaflow] LISTEN connection lost; opening a new one", error ?? "");
            schedule();
          } else {
            console.error(
              "[mutaflow] LISTEN connection lost: invalidations from other instances stop. Pass a function that connects, to reconnect.",
              error ?? "",
            );
          }
        };
        const detach = () => {
          connection.removeListener("notification", onNotification);
          connection.removeListener("error", onDrop);
          connection.removeListener("end", onDrop);
        };

        connection.on("notification", onNotification);
        connection.on("error", onDrop);
        connection.on("end", onDrop);
        current = { client: connection, detach };
        await connection.query(`LISTEN "${channel}"`);
        delay = firstDelay;
        // Messages sent while it was down, or before the first LISTEN, are lost.
        if (!stopped) onGap?.();
      };

      const open = async () => {
        if (stopped) return;
        let opened: PostgresListenClient | undefined;
        try {
          const connection = await (listener as () => Promise<PostgresListenClient>)();
          if (stopped) {
            await connection.end?.();
            return;
          }
          opened = connection;
          await attach(connection);
        } catch (error) {
          // Dropped during LISTEN: onDrop has seen to it already.
          if (opened && current?.client !== opened) return;
          console.warn("[mutaflow] LISTEN connection failed; trying again", error);
          if (current) {
            current.client.on("error", ignoreError);
            current.detach();
            void Promise.resolve(current.client.end?.()).catch(ignoreError);
            current = undefined;
          }
          schedule();
        }
      };

      const schedule = () => {
        if (stopped) return;
        clearTimeout(timer);
        timer = setTimeout(() => void open(), delay);
        delay = Math.min(delay * 2, 30_000);
      };

      const ready = reconnects
        ? open()
        : attach(listener as PostgresListenClient).catch((error: unknown) => console.error("[mutaflow] LISTEN failed", error));

      return () => {
        stopped = true;
        clearTimeout(timer);
        void ready
          .then(async () => {
            const held = current;
            current = undefined;
            if (!held) return;
            if (reconnects) held.client.on("error", ignoreError);
            held.detach();
            if (reconnects) {
              await held.client.end?.();
            } else {
              await held.client.query(`UNLISTEN "${channel}"`);
            }
          })
          .catch(() => {});
      };
    },
  };
}
