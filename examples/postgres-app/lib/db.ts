import pg from "pg";

import { ensurePostgresSchema } from "mutaflow/postgres";

export const connectionString = process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";

// Next.js may load this module more than once in a process.
const shared = globalThis as typeof globalThis & { __shopPool?: pg.Pool };

function createPool() {
  const pool = new pg.Pool({ connectionString, max: 10 });
  // An idle connection the database closed (a restart, a failover): the pool
  // opens a new one, but without this listener the error stops the process.
  pool.on("error", (error) => console.warn("[shop] idle database connection lost:", error.message));
  return pool;
}

export const pool = (shared.__shopPool ??= createPool());

export async function prepareDatabase() {
  // The tables of the idempotency, saga and invalidation stores.
  await ensurePostgresSchema(pool);
  // The shop's own. One statement, under a lock: servers may start together.
  await pool.query(`DO $$ BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('shop schema'));
    CREATE TABLE IF NOT EXISTS shops (id text PRIMARY KEY, stock integer NOT NULL CHECK (stock >= 0));
    CREATE TABLE IF NOT EXISTS reservations (purchase text PRIMARY KEY, shop text NOT NULL, released boolean NOT NULL DEFAULT false);
    CREATE TABLE IF NOT EXISTS charges (purchase text PRIMARY KEY, shop text NOT NULL, amount integer NOT NULL, refunded boolean NOT NULL DEFAULT false);
    CREATE TABLE IF NOT EXISTS orders (number bigserial, purchase text PRIMARY KEY, shop text NOT NULL, customer text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS crashes (purchase text PRIMARY KEY);
  END $$`);
}

/** Runs `work` in one transaction. */
export async function transaction<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
