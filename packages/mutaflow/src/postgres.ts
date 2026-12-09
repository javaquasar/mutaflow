/**
 * Postgres: idempotency results, saga progress and rate limits in tables of
 * the database the app already has, shared by every server instance, with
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

  return name.split(".").map((part) => `"${part}"`).join(".");
}

function names(tables: PostgresTables = {}) {
  return {
    idempotency: table(tables.idempotency ?? "mutaflow_idempotency"),
    sagas: table(tables.sagas ?? "mutaflow_sagas"),
    rateLimits: table(tables.rateLimits ?? "mutaflow_rate_limits"),
  };
}

/** The name of an index on a table: unqualified, as Postgres creates it in the table's schema. */
function indexName(quotedTable: string): string {
  const last = quotedTable.split(".").at(-1)!;
  return `${last.slice(0, -1)}_expires_at"`;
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
  ];
}

/** Creates the tables if they do not exist. Safe to run at every start. */
export async function ensurePostgresSchema(client: PostgresClientLike, tables: PostgresTables = {}): Promise<void> {
  const query = toQuery(client);

  for (const statement of postgresSchema(tables)) {
    await query(statement);
  }
}

/**
 * Deletes expired rows. Expired rows are ignored anyway; run this now and
 * then (a cron job) to keep the tables small. Returns how many it deleted.
 */
export async function prunePostgresStores(client: PostgresClientLike, tables: PostgresTables = {}): Promise<number> {
  const query = toQuery(client);
  const t = names(tables);
  let deleted = 0;

  for (const [name, column] of [[t.idempotency, "expires_at"], [t.sagas, "expires_at"], [t.rateLimits, "reset_at"]] as const) {
    deleted += (await query(`DELETE FROM ${name} WHERE ${column} <= clock_timestamp() RETURNING 1 AS deleted`)).length;
  }

  return deleted;
}

export type PostgresSerializer = { stringify(value: unknown): string; parse(text: string): unknown };

export type PostgresStoreOptions = {
  tables?: PostgresTables;
  /** How records and saga states are written to text. Default: `JSON`. */
  serializer?: PostgresSerializer;
};

function isRecord(value: unknown): value is IdempotencyRecord {
  return typeof value === "object" && value !== null
    && ((value as IdempotencyRecord).state === "pending" || (value as IdempotencyRecord).state === "done")
    && typeof (value as IdempotencyRecord).fingerprint === "string";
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
