import { createMemoryIdempotencyStore } from "mutaflow/next/server";

// In memory, like the todos in lib/data.ts: enough for one dev or demo server.
// With several server instances, implement IdempotencyStore over Redis or the
// database, so that all instances see the same mutation ids.
export const idempotencyStore = createMemoryIdempotencyStore();
