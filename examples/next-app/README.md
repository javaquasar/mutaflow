# Next App Example

A full App Router example for Mutaflow.

## What it shows

- real Next.js App Router structure
- a real server action in [app/actions.ts](app/actions.ts)
- one action client for every server action, in [lib/action-client.ts](lib/action-client.ts) (`createActionClient`), set once:
  - the cache bindings;
  - the user, as a typed `ctx` read from a cookie that [proxy.ts](proxy.ts) gives each browser;
  - idempotency per user;
  - an audit entry per call with the user as `actor`, written after the response with Next's `after()` (see `/api/audit`);
  - `handleError`, which logs an unexpected error and answers with a message the form shows. Try the title `simulate outage`;
  - `broadcast`: what each successful mutation invalidated goes to the other open pages over Server-Sent Events (`mutaflow/realtime`, [lib/realtime.ts](lib/realtime.ts), [app/api/invalidations/route.ts](app/api/invalidations/route.ts)). [LiveRefresh](app/_components/LiveRefresh.tsx) refreshes the page for other users' changes and skips its own. Open the page in two browsers (or a private window: another user) and add a todo in one.
- a rate limit of 5 new todos per 10 seconds per user. The client flow waits it out (`waitOnRateLimit`): a sixth todo stays on screen as pending and is saved when the window allows it.
- one mutation definition in [lib/todos.mutation.ts](lib/todos.mutation.ts) with `defineMutation`: the name, a zod input schema and the cache contract. `action.mutation(createTodo, ...)` validates the input again on the server and applies the contract; `createTodo.client(...)` builds the flow that reports the same invalidations and validates the form with the same schema
- a form submitted through `useFlowForm` in [app/_components/TodoExperience.tsx](app/_components/TodoExperience.tsx): `<form action>` with `useActionState`, field errors from the schema and from the server, and optimistic UI. The todo list comes from the Server Component, and the optimistic item is layered on top with React `useOptimistic`
- the list is cached with the `todos.list` tag ([lib/data.ts](lib/data.ts)), which the contract revalidates, so the real todo replaces the optimistic one in the same transition
- a flow defined in [lib/flows.ts](lib/flows.ts)
- a reusable invalidation registry built on `mutaflow/next`
- `consistency.immediate(...)` for read-your-own-writes behavior
- event-driven mutation tracking and a richer devtools panel
- a payment that charges once, at `/pay/<any order id>` ([app/pay/[orderId]](app/pay/[orderId]), [app/payment-actions.ts](app/payment-actions.ts)): `drop` concurrency for double clicks, `idempotency` for a retry after a lost response (or one that arrives while the first call still runs), and a check of the order for a second tab. The fake card processor in [lib/payments.ts](lib/payments.ts) charges every call it gets, and the page shows the charge count
- a checkout saga, at `/checkout/<any checkout id>` ([app/checkout](app/checkout), [app/checkout-actions.ts](app/checkout-actions.ts), [lib/checkout.ts](lib/checkout.ts)): `mutaflow/saga` reserves a mug, charges the card and confirms the order; pick what goes wrong, and see the steps done before it undone (the mug back in stock, the charge refunded) and each step's state from `status()`. Its progress is kept per mutation id and user (`scope`), so a lost response is retried without a second charge
- a note editor, at `/notes/<any note id>` ([app/notes/[noteId]](app/notes/[noteId]), [app/note-actions.ts](app/note-actions.ts), [lib/note-flows.ts](lib/note-flows.ts)): an edit made offline is kept in an outbox (IndexedDB) across reloads and saved once when the connection is back; a save in one tab shows in the others (`createTabSync`); an edit of an old version comes back as a conflict with the note as it is now, and **Keep mine** saves over it (`version`, `precondition`, `rebase`)

## Files to start with

- [lib/todos.mutation.ts](lib/todos.mutation.ts)
- [app/page.tsx](app/page.tsx)
- [lib/action-client.ts](lib/action-client.ts)
- [app/actions.ts](app/actions.ts)
- [app/_components/TodoExperience.tsx](app/_components/TodoExperience.tsx)
- [app/_components/DevtoolsPanel.tsx](app/_components/DevtoolsPanel.tsx)
- [lib/flows.ts](lib/flows.ts)

## Run locally

```powershell
cd examples/next-app
npm install
npm run dev
```

Then open `http://localhost:3000`.

Mutation ids for idempotent retries are kept in memory. To keep them in Redis, as an app with several server instances must, set `REDIS_URL` ([lib/idempotency.ts](lib/idempotency.ts)):

```powershell
docker run -d -p 6379:6379 redis:8-alpine
$env:REDIS_URL = "redis://localhost:6379"
npm run dev
```

## End-to-end tests

```powershell
npm run build
npm run test:e2e
```

CI runs them with `REDIS_URL` set.

## Notes

This example uses a tiny in-memory server-side data module in [lib/data.ts](lib/data.ts) so the focus stays on Mutaflow and not on database setup.

If your app uses `next-safe-action`, the corresponding Mutaflow helper API lives at `mutaflow/next-safe-action`.

