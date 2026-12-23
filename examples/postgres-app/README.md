# Postgres App Example

A shop that runs on several servers with one Postgres and nothing else: no Redis, no message broker. It uses `mutaflow/postgres`, `mutaflow/saga` and `mutaflow/realtime` together.

## What it shows

- A purchase is a saga of three steps (take a mug, charge the card, place the order), in [lib/shop.ts](lib/shop.ts). When a step fails, the steps before it are undone. Each step and each undo writes under the purchase's id, so it is safe to run twice.
- [app/actions.ts](app/actions.ts) keeps the results in Postgres (`idempotency`), scoped to the customer: a lost answer that is asked for again buys one mug.
- A purchase whose answer never came waits in the browser's outbox ([lib/flows.ts](lib/flows.ts)) and is sent again with the same id. If the server died after the charge, the saga goes on from there, on any server.
- Other customers' pages follow ([lib/realtime.ts](lib/realtime.ts)): over LISTEN/NOTIFY and Server-Sent Events, or by polling a table for serverless hosts (`/shop/demo?live=poll`). The page starts from `hub.position()`, so a change made while it was loading is not missed.
- The tables are created when a server starts, in [instrumentation.ts](instrumentation.ts). Several servers may start at once.

"What goes wrong" on the page picks a failure. "The server dies after the charge" works only with `SHOP_FAULTS=1`.

After a server died, its purchase goes on once `pendingTtlMs` has passed: 15 seconds here, 5 minutes by default. Keep it longer than your slowest call.

## Run it

The example uses the package of this repository, so build that first, from the repository root:

```sh
npm ci
npm run build --workspace mutaflow
docker run -d --name shop-postgres -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:17-alpine
cd examples/postgres-app
npm ci
npm run dev
```

Another database: set `DATABASE_URL`.

The end-to-end tests start two servers from the production build, and a third one that they kill. One test closes every connection to the database, so give them one of their own:

```sh
npm run build
npx playwright install chromium
npm run test:e2e
```
