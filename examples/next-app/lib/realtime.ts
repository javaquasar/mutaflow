// Sends the invalidations of each successful mutation to the other open
// pages, over Server-Sent Events (app/api/invalidations/route.ts). One hub per
// server process, kept on globalThis like the in-memory data. With several
// instances, pass a transport that reaches all of them:
// createRedisInvalidationTransport from mutaflow/redis, or Postgres
// LISTEN/NOTIFY from mutaflow/postgres.
import { createInvalidationHub, type InvalidationHub } from "mutaflow/realtime";

const globalHub = globalThis as typeof globalThis & { __exampleInvalidationHub?: InvalidationHub };

export const hub = (globalHub.__exampleInvalidationHub ??= createInvalidationHub());
