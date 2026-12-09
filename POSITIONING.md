# Mutaflow Positioning

How we describe Mutaflow: in the READMEs, on the documentation site, in talks and posts. When one of those changes, it should still agree with this page.

## In one line

**Mutations that survive real users.**

The longer version: optimistic UI, retries, conflicts, offline queues and cache invalidation for React and Next.js, declared once per mutation and tested like code.

## What Mutaflow is

The mutation layer of a React app. Calling a Server Action, or an HTTP endpoint, is easy. Making the change behave is the hard part. Users click twice, lose the connection halfway through a save, edit in two tabs, or change a record a colleague just changed. Mutaflow is a library for that part.

A mutation is described once: its input, its optimistic update, how concurrent runs behave, what may be retried and which caches it refreshes. The server action and the client both use that description. Devtools show every run, and tests can replay it.

## The advantages, and what backs each one

| Claim | Backed by |
|---|---|
| **One definition, both sides** | `defineMutation`: name, schema and cache contract shared by the server action and the client flow; `@mutaflow/eslint-plugin` and the `mutaflow-contracts` CLI in CI |
| **Correct when users are not careful** | concurrency per key, idempotent retries by mutation id, conflicts and three-way merge, the offline outbox, tab sync, the undo window |
| **Optimistic UI that never lies** | optimistic layers per run, temporary ids, `useOptimisticFlow` on Server Component data, `mutaflow/query` and `mutaflow/swr` |
| **Cache refresh you can check** | the typed tag and path registry, `cacheTags` for reads, cache coverage tests, `mutaflow/realtime` |
| **Every run, visible and replayable** | the event log, `@mutaflow/devtools`, `mutaflow/otel`, `mutaflow/sentry`, record and replay, `fuzzRaces`, fault injection |
| **Fits the stack you have** | Server Actions, next-safe-action, `mutaflow/http` (React Router 7, TanStack Start), `mutaflow/react-native`; adopted one flow at a time; 5.7 kB gzip for `createFlow` and `runFlow` |
| **Built to be relied on** | 1.0 with a written stability and deprecation policy ([docs/STABILITY.md](docs/STABILITY.md)), a versioned wire protocol, npm provenance, security tests and CodeQL before every release |

A claim goes on this list only when shipped code backs it. If you cannot point at the code, leave the claim out.

## Who it is for

Teams building React apps with many mutations, whose users should not lose work:
- SaaS dashboards and admin panels;
- collaborative tools, where two people edit the same record;
- apps used on phones and on poor networks;
- checkouts, payments and other actions that must happen once.

They usually already have Server Actions or an API, Zod or another Standard Schema library, and often TanStack Query or SWR for reads. Mutaflow sits next to all of them.

## Who it is not for

- **A form that posts and reloads the page.** A plain Server Action is enough.
- **Caching reads.** Keep TanStack Query or SWR. Mutaflow writes its optimistic updates into their caches and does not replace them.
- **Validating and authorizing actions alone.** next-safe-action does that well, and Mutaflow wraps its actions.

## Next to other tools

- **next-safe-action** builds the safe server action: validation, middleware, typed context. Mutaflow runs the mutation around it. They work together (`mutaflow/next-safe-action`).
- **TanStack Query and SWR** cache reads, and run a mutation as a request with callbacks. Mutaflow adds what the mutation itself needs: an id the server deduplicates, an offline queue, conflicts, and a cache contract the server applies.
- **Hand-written `useOptimistic` and `revalidateTag`** are fine for one form. Across an app, the same questions come back in every component. Mutaflow answers them once, in the flow.

## How we talk about it

- Lead with what users run into (double clicks, lost answers, offline, stale edits), not with the API.
- Show, then claim: the [live demo](https://javaquasar.github.io/mutaflow/demo) lets you make every failure happen.
- Be plain about scope. Say what Mutaflow does not do, and point to the tool that does.
- Keep the API explicit: what is optimistic, what is retried and what is invalidated is written in the flow, not inferred.
