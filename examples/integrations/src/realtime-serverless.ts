// Other users' changes on a serverless host (Vercel, Netlify, Lambda): no
// instance keeps a stream open, so browsers poll a log in Postgres, or listen
// to a hosted service. On a long-running server, Postgres LISTEN/NOTIFY
// carries messages between instances instead of Redis.
import pg from "pg";
import { createInvalidationHub, pollingSource, pusherSource, subscribeToInvalidations, type PusherChannelLike } from "mutaflow/realtime";
import { createPostgresInvalidationLog, createPostgresInvalidationTransport } from "mutaflow/postgres";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

// 1. Serverless: every instance writes to the table; browsers poll it.
export const hub = createInvalidationHub({ log: createPostgresInvalidationLog(pool) });
// app/actions.ts:  createMutationAction(renameTodo, handler, cache, { broadcast: hub.publish })
// app/api/invalidations/route.ts:
export const GET = (request: Request) => hub.pollResponse(request);
// A cron job: prunePostgresStores(pool) deletes invalidations older than an hour.

// In the browser:
export function listenByPolling(refresh: () => void) {
  return subscribeToInvalidations({
    source: pollingSource("/api/invalidations", { intervalMs: 5000 }),
    onInvalidate: refresh,
    onReset: refresh,
  });
}

// 2. Serverless with a hosted service: the server triggers, the browser subscribes.
type PusherServer = { trigger(channel: string, event: string, data: unknown): Promise<unknown> };
export const pusherBroadcast = (pusher: PusherServer) => (message: unknown) => pusher.trigger("invalidations", "invalidate", message);
export function listenWithPusher(channel: PusherChannelLike, refresh: () => void) {
  return subscribeToInvalidations({ source: pusherSource(channel), onInvalidate: refresh });
}

// 3. Long-running servers: LISTEN/NOTIFY between instances, SSE to browsers.
// A function that connects: a dropped connection is replaced, and browsers get a reset.
const listen = async () => {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  return client;
};
export const listeningHub = createInvalidationHub({ transport: createPostgresInvalidationTransport(pool, listen) });
