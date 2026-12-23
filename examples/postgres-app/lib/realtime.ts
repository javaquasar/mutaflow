import pg from "pg";

import { createPostgresInvalidationLog, createPostgresInvalidationTransport } from "mutaflow/postgres";
import { createInvalidationHub, type InvalidationHub } from "mutaflow/realtime";

import { connectionString, pool } from "./db";

// A connection of its own to LISTEN on; the transport opens another when it drops.
async function listen() {
  const client = new pg.Client({ connectionString, keepAlive: true, application_name: "shop-listen" });
  await client.connect();
  return client;
}

const shared = globalThis as typeof globalThis & { __shopHub?: InvalidationHub };

// The transport carries messages to the open streams of every server; the log
// keeps them for browsers that poll. An app needs one of the two.
export const hub = (shared.__shopHub ??= createInvalidationHub({
  transport: createPostgresInvalidationTransport(pool, listen),
  log: createPostgresInvalidationLog(pool),
}));
