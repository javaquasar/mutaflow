# Mutaflow

[![CI](https://github.com/javaquasar/mutaflow/actions/workflows/ci.yml/badge.svg)](https://github.com/javaquasar/mutaflow/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

**Mutations that survive real users.** Optimistic UI, retries, conflicts, offline queues and cache invalidation for React and Next.js, declared once per mutation and tested like code.

**Documentation:** https://javaquasar.github.io/mutaflow/ · **Live demo:** https://javaquasar.github.io/mutaflow/demo · **Tutorial:** [an optimistic form in 10 minutes](https://javaquasar.github.io/mutaflow/guide/tutorial) · **Next.js app in your browser:** [CodeSandbox](https://codesandbox.io/p/devbox/github/javaquasar/mutaflow/tree/main/examples/published-next-app)

Calling a Server Action takes one line. The rest of the work starts when users click twice, lose the connection halfway through a save, edit in two tabs, or change a record a colleague just changed. Mutaflow handles that part. You describe a mutation once: its input, its optimistic update, how concurrent runs behave, what may be retried and which caches it refreshes. The server action and the client both use that definition, devtools show it, and your tests can check it.

## Start

A new Next.js app with an optimistic form, rollback and the devtools panel, no database needed:

```bash
npx create-next-app@latest my-app -e https://github.com/javaquasar/mutaflow/tree/main/examples/published-next-app
```

In an app you already have: `npm install mutaflow`, then the [Quick Start](docs/FEATURES.md#quick-start).

## Why Mutaflow

- **One definition, both sides.** `defineMutation` holds a mutation's name, input schema and cache contract. The server action validates and invalidates with it, and the client flow reports exactly what the server refreshed. Nothing is kept as a string in two places, and the ESLint plugin and the `mutaflow-contracts` CLI catch drift in CI.
- **Correct when users are not careful.** Double clicks and autosave are handled by concurrency per key (`queue`, `drop`, `latest`). A lost response is retried with the same mutation id, so the server applies the change once. A stale edit comes back as a conflict that can be merged. While offline, changes wait in an outbox and survive a reload. Several tabs share one queue. An undo window holds a delete before it is sent.
- **Optimistic UI that never lies.** Each run's optimistic update is a layer over the confirmed data. Fresh data from the server keeps the runs still in flight on top, and a failed run removes only its own layer. Temporary ids turn into real ids in links and in later requests. This works over Server Component data (`useOptimistic`), a store of its own, or the TanStack Query and SWR caches.
- **Cache refresh you can check.** Tags and paths come from a typed registry, reads use the same registry (`cacheTags`), and a coverage test fails when a read is never refreshed or an invalidation is never read. Other users' screens refresh too (`mutaflow/realtime`).
- **Every run, visible and replayable.** Each run writes an event log. It feeds the devtools overlay, OpenTelemetry and Sentry, with one trace from the click to the server handler. You can record a race in the browser and replay it as a test, let `fuzzRaces` try hundreds of orderings, and inject faults in development.
- **Fits the stack you have.** It works with plain Server Actions, next-safe-action, React Router 7 and TanStack Start (`mutaflow/http`), and React Native. Adopt it one mutation at a time. It is tree-shaken: `createFlow` and `runFlow` are 6.1 kB gzip, and the whole runtime is 10.7 kB.
- **Built to be relied on.** 1.0 freezes the stable API under semantic versioning and a written deprecation policy ([STABILITY.md](docs/STABILITY.md)). The wire protocol is versioned. Every package is published from CI with npm provenance, after security tests and CodeQL.

### When to use it

Mutaflow pays off when an app has many mutations and users who should not lose work. That includes dashboards, admin panels, collaborative editors, apps on flaky networks, and buttons that must not charge twice. For a form that posts and reloads the page, a plain Server Action is enough. For caching reads, keep TanStack Query or SWR: Mutaflow handles the mutations and writes its optimistic updates into their caches.

## Devtools

Every run of every flow, in a timeline you can filter and inspect:

![Mutaflow Devtools Overview](docs/assets/devtools-overview.svg)

![Mutaflow Devtools Inspector](docs/assets/devtools-inspector.svg)

## Packages

- [packages/mutaflow](packages/mutaflow): main runtime package
- [packages/devtools](packages/devtools): grouped timeline, filters, summary, and inspector UI
- [packages/testkit](packages/testkit): test assertions, replay, race fuzzing and the `mutaflow-contracts` CLI
- [packages/eslint-plugin](packages/eslint-plugin): ESLint rules for contracts, idempotent writes, registry tags and flow names

## Quick Start

A Next.js page that creates posts. `Post` and `CreatePostInput` are your types, and `db` is your data layer:

```ts
// lib/posts.ts
export type Post = { id: string; title: string; pending?: boolean };
export type CreatePostInput = { title: string };
```

Declare the cache effects of a mutation once, in a module shared by the server and the client:

```ts
// lib/post-contract.ts (no "use client" / "use server")
import { defineFlowContract } from "mutaflow";
import { consistency, tags, paths } from "mutaflow/next";
import type { CreatePostInput, Post } from "./posts";

export const createPostContract = defineFlowContract<CreatePostInput, Post>({
  consistency: ({ result }) =>
    consistency.immediate({
      tags: [tags.posts.list(), tags.posts.byId(result.id)],
      paths: [paths.posts(result.id)],
    }),
});
```

The server action applies the contract after it succeeds. `updateTag` exists from Next.js 16 and gives `consistency.immediate` read-your-own-writes; on Next.js 15, leave it out and tags are expired with `revalidateTag`:

```ts
// app/actions.ts
"use server";
import { revalidatePath, revalidateTag, updateTag } from "next/cache";
import { withFlowContract } from "mutaflow/next/server";
import { db } from "@/lib/db";
import { createPostContract } from "@/lib/post-contract";
import type { CreatePostInput } from "@/lib/posts";

export const createPost = withFlowContract(
  createPostContract,
  async (input: CreatePostInput) => db.posts.insert(input),
  { revalidateTag, updateTag, revalidatePath },
);
```

The client flow uses the same contract, so its events and devtools report exactly what the server invalidated:

```ts
// lib/flows.ts
"use client";
import { createFlow, optimistic } from "mutaflow";
import { createServerActionAdapter } from "mutaflow/next";
import { createPost } from "@/app/actions";
import { createPostContract } from "./post-contract";
import type { CreatePostInput, Post } from "./posts";

export const createPostFlow = createFlow({
  name: "createPost",
  action: createServerActionAdapter(createPost),
  ...createPostContract,
  optimistic: optimistic.insert<CreatePostInput, Post>({
    target: "posts:list",
    item: (input) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
  }),
});
```

The page caches the posts under the tag the contract invalidates, so after the action it reads them again, with the new post. This is `cacheComponents`, on in new Next.js 16 apps; without it, `unstable_cache(() => db.posts.list(), ["posts"], { tags: cacheTags(tags.posts.list()) })` does the same:

```tsx
// app/posts/page.tsx
import { cacheTag } from "next/cache";
import { cacheTags, tags } from "mutaflow/next";
import { db } from "@/lib/db";
import { Posts } from "./posts-list";

async function listPosts() {
  "use cache";
  cacheTag(...cacheTags(tags.posts.list()));
  return db.posts.list();
}

export default async function PostsPage() {
  return <Posts posts={await listPosts()} />;
}
```

Render them with `useOptimisticFlow`. The optimistic item is layered on top of the data from the page and replaced by the real post when the revalidated data arrives; there is no client store to hydrate:

```tsx
// app/posts/posts-list.tsx
"use client";
import { useOptimisticFlow } from "mutaflow/react";
import { createPostFlow } from "@/lib/flows";
import type { Post } from "@/lib/posts";

export function Posts({ posts }: { posts: Post[] }) {
  const createPost = useOptimisticFlow(createPostFlow, posts);

  return (
    <>
      <button disabled={createPost.pending} onClick={() => createPost.run({ title: "Hello" })}>
        New post
      </button>
      <ul>
        {createPost.state.map((post) => (
          <li key={post.id} style={{ opacity: post.pending ? 0.5 : 1 }}>
            {post.title}
          </li>
        ))}
      </ul>
    </>
  );
}
```

## What You Get

- `createFlow`, `runFlow`, `useFlow`, `useOptimisticFlow`
- optimistic UI on top of Server Component data through React `useOptimistic`, with no client store to hydrate
- flow contracts: cache invalidations declared once and applied by the server action via `withFlowContract`
- optimistic resources with rollback and reconcile, typed through `defineResource<T>(key)`
- typed forms: `useFlowForm` on top of `useActionState`, with Standard Schema parsing and field errors from the client and from next-safe-action, and `createFormAction` so the form works before JavaScript has loaded
- a failure protocol for Server Actions: return `actionFailure(...)` so field errors and messages survive production builds, where Next.js hides thrown error messages
- concurrency per mutation key: queue runs, drop double submits, or keep only the latest (autosave)
- lifecycle hooks and middleware
- a bounded mutation event log with sinks: `mutaflow/otel` (one span per run) and `mutaflow/sentry` (breadcrumbs and issues), plus an optional span per server action call with the tags and paths it invalidated
- an offline outbox (`mutaflow/outbox`): changes survive a reload or a lost connection and are sent again with the same mutation id
- several tabs (`mutaflow/tabs`): runs of one tab show in the others, and `concurrency: { tabs: true }` keeps tabs from paying twice
- conflicts: `version` and `precondition` answer a stale edit with the record as it is now, and `rebase` saves over it
- cache coverage: `cacheTags` for reads, and a test that every read is refreshed and every invalidation is used
- record and replay: export the runs of a page and replay the race in a test
- `mutaflow/http` for React Router 7, TanStack Start and other `Request`/`Response` servers
- `mutaflow/next`, `mutaflow/next/server`, and `mutaflow/next-safe-action`
- `@mutaflow/devtools`
- `@mutaflow/testkit`

## How It Works

- every feature, with its options and examples: [docs/FEATURES.md](docs/FEATURES.md)
- concept guide: [docs/CONCEPTS.md](docs/CONCEPTS.md)
- includes step-by-step explanations and Mermaid diagrams for flow runtime, optimistic updates, Next cache integration, devtools, and testkit

## Comparison

### Mutaflow vs `next-safe-action`

`next-safe-action` builds the server action: input validation, middleware with typed context, server error handling.

Mutaflow organizes what happens around the call: optimistic updates, retries and cancellation, cache invalidation declared once for both sides, form field errors, and an event log for devtools and tests.

They work together: `mutaflow/next-safe-action` wraps a safe action into a flow. See the [feature table and an example](docs/FEATURES.md#mutaflow-vs-next-safe-action).

### Mutaflow vs TanStack Query and SWR

TanStack Query and SWR cache reads, and run a mutation as a request with callbacks around it. Mutaflow is about the mutation itself: an id the server deduplicates, a queue that survives going offline, conflicts, and a cache contract that the server applies. It works alongside them: `mutaflow/query` and `mutaflow/swr` keep Mutaflow's optimistic layers in their caches. See [migrating from `useMutation`](docs/migration/tanstack-query.md).

### Mutaflow vs Handwritten Server Action Glue

Handwritten glue is flexible, but it usually scatters mutation behavior across:
- server action bodies
- optimistic client state
- retries and cancellations
- cache invalidation calls
- logging and error handling

`useOptimistic` plus `revalidateTag` is fine for one form. Across a whole app, the same questions come back in every component: what happens on a double click, on a lost response, offline, or in a second tab. Mutaflow answers them once, in the flow, and makes every answer visible in devtools and testable.

## Examples

- [examples/basic/README.md](examples/basic/README.md)
- [examples/next-app/README.md](examples/next-app/README.md)
- [examples/published-next-app/README.md](examples/published-next-app/README.md)
- [examples/react-router-app/README.md](examples/react-router-app/README.md)
- [examples/tanstack-start-app/README.md](examples/tanstack-start-app/README.md)
- [examples/tanstack-query-app/README.md](examples/tanstack-query-app/README.md)
- [examples/postgres-app/README.md](examples/postgres-app/README.md)

## Release Readiness

- release checklist: [RELEASING.md](RELEASING.md)
- versioning discipline: [VERSIONING.md](VERSIONING.md)
- release history: [CHANGELOG.md](CHANGELOG.md)

## Repository Notes

The repo uses `packages/` intentionally so the runtime and ecosystem packages can evolve together.

See also:
- [POSITIONING.md](POSITIONING.md)
- [MVP_API.md](MVP_API.md) (the v0.1 design, historical)
- [ECOSYSTEM_ROADMAP.md](ECOSYSTEM_ROADMAP.md)
- [CONTRIBUTING.md](CONTRIBUTING.md)
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
