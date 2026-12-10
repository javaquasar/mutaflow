// Server side of mutations with Postgres instead of Redis: idempotent
// retries, a shared rate limit and sagas in tables of the app's database.
import { Pool } from "pg";
import { defineMutation } from "mutaflow/next";
import { createMutationAction } from "mutaflow/next/server";
import {
  createPostgresIdempotencyStore,
  createPostgresRateLimiter,
  createPostgresSagaStore,
  ensurePostgresSchema,
  prunePostgresStores,
} from "mutaflow/postgres";
import { createSagaRunner, defineSaga } from "mutaflow/saga";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

// Once, at start-up or in a migration (postgresSchema() returns the SQL).
export const ready = ensurePostgresSchema(pool);

const idempotencyStore = createPostgresIdempotencyStore(pool);
const limiter = createPostgresRateLimiter(pool);

export const renameTodo = defineMutation<{ id: string; title: string; userId: string }, { id: string; title: string }>({
  name: "renameTodo",
  invalidate: [{ kind: "tag", value: "todos" }],
});

// A retry after a lost answer reaches any instance and gets the saved result.
export const renameTodoAction = createMutationAction(
  renameTodo,
  async (input) => {
    await pool.query("UPDATE todos SET title = $2 WHERE id = $1", [input.id, input.title]);
    return { id: input.id, title: input.title };
  },
  { revalidateTag: () => {} }, // `revalidateTag` from "next/cache" in a Next.js app
  {
    idempotency: { store: idempotencyStore, scope: (input) => input.userId },
    rateLimit: { limiter, limit: 30, windowMs: 60_000, key: (input) => input.userId },
  },
);

// A saga keeps its progress in Postgres: a retry goes on from the step it stopped at.
const checkout = defineSaga<{ orderId: string }, { orderId: string }>({
  name: "checkout",
  steps: [
    {
      name: "reserve",
      run: async ({ input }) => {
        await pool.query("UPDATE stock SET reserved = reserved + 1 WHERE order_id = $1", [input.orderId]);
      },
      compensate: async ({ input }) => {
        await pool.query("UPDATE stock SET reserved = reserved - 1 WHERE order_id = $1", [input.orderId]);
      },
    },
    { name: "confirm", run: async ({ input }) => ({ orderId: input.orderId }) },
  ],
});
export const runCheckout = createSagaRunner(checkout, { store: createPostgresSagaStore(pool) });

// Now and then (a cron job): delete expired rows.
export async function cleanUp() {
  return prunePostgresStores(pool);
}
