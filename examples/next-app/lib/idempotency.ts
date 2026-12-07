import { Redis } from "ioredis";
import { createMemoryIdempotencyStore, type IdempotencyStore } from "mutaflow/next/server";
import { createRedisIdempotencyStore } from "mutaflow/redis";

// With REDIS_URL, mutation ids are kept in Redis and shared by every server
// instance: a retry that lands on another instance still gets the stored
// result. Without it, in memory: enough for one dev or demo server.
function createStore(): IdempotencyStore {
  const url = process.env.REDIS_URL;

  if (!url) {
    return createMemoryIdempotencyStore();
  }

  return createRedisIdempotencyStore(new Redis(url, { maxRetriesPerRequest: 2 }), { prefix: "example:" });
}

// One store per server process, also when Next.js loads this module more than once.
const globalStore = globalThis as typeof globalThis & { __mutaflowIdempotencyStore?: IdempotencyStore };

export const idempotencyStore = (globalStore.__mutaflowIdempotencyStore ??= createStore());
