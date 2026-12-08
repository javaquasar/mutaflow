# Mutaflow

[![CI](https://github.com/javaquasar/mutaflow/actions/workflows/ci.yml/badge.svg)](https://github.com/javaquasar/mutaflow/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

Mutation orchestration for Next.js Server Actions.

**Documentation:** https://javaquasar.github.io/mutaflow/ · **Live demo:** https://javaquasar.github.io/mutaflow/demo

Mutaflow is for the part that starts after an action is callable:
- optimistic UI
- rollback and reconcile
- invalidation and consistency
- server action orchestration
- mutation devtools and test helpers

## Why Mutaflow

Server Actions are powerful, but production mutation flows still end up spread across optimistic state, invalidation, retries, redirects, error handling, and custom glue code.

Mutaflow gives that lifecycle one place to live.

## Visuals

### Devtools Overview

![Mutaflow Devtools Overview](docs/assets/devtools-overview.svg)

### Devtools Inspector

![Mutaflow Devtools Inspector](docs/assets/devtools-inspector.svg)

## Packages

- [packages/mutaflow](packages/mutaflow): main runtime package
- [packages/devtools](packages/devtools): grouped timeline, filters, summary, and inspector UI
- [packages/testkit](packages/testkit): test assertions, replay, race fuzzing and the `mutaflow-contracts` CLI
- [packages/eslint-plugin](packages/eslint-plugin): ESLint rules for contracts, idempotent writes, registry tags and flow names

## Quick Start

Declare the cache effects of a mutation once, in a module shared by the server and the client:

```ts
// lib/post-contract.ts (no "use client" / "use server")
import { defineFlowContract } from "mutaflow";
import { consistency, tags, paths } from "mutaflow/next";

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

export const createPostFlow = createFlow({
  action: createServerActionAdapter(createPost),
  ...createPostContract,
  optimistic: optimistic.insert({
    target: "posts:list",
    item: (input) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
  }),
});
```

Render it with `useOptimisticFlow`. The optimistic item is layered on top of the data from your Server Component and replaced by the real post when the revalidated data arrives; there is no client store to hydrate:

```tsx
"use client";
import { useOptimisticFlow } from "mutaflow/react";

export function Posts({ posts }: { posts: Post[] }) {
  const createPost = useOptimisticFlow(createPostFlow, posts);

  return (
    <>
      <button disabled={createPost.pending} onClick={() => createPost.run({ title: "Hello" })}>
        New post
      </button>
      {createPost.state.map((post) => <PostRow key={post.id} post={post} />)}
    </>
  );
}
```

## What You Get

- `createFlow`, `runFlow`, `useFlow`, `useOptimisticFlow`
- optimistic UI on top of Server Component data through React `useOptimistic`, with no client store to hydrate
- flow contracts: cache invalidations declared once and applied by the server action via `withFlowContract`
- optimistic resources with rollback and reconcile, typed through `defineResource<T>(key)`
- typed forms: `useFlowForm` on top of `useActionState`, with Standard Schema parsing and field errors from the client and from next-safe-action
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

- concept guide: [docs/CONCEPTS.md](docs/CONCEPTS.md)
- includes step-by-step explanations and Mermaid diagrams for flow runtime, optimistic updates, Next cache integration, devtools, and testkit

## Comparison

### Mutaflow vs `next-safe-action`

`next-safe-action` builds the server action: input validation, middleware with typed context, server error handling.

Mutaflow organizes what happens around the call: optimistic updates, retries and cancellation, cache invalidation declared once for both sides, form field errors, and an event log for devtools and tests.

They work together: `mutaflow/next-safe-action` wraps a safe action into a flow. See the [feature table and an example](packages/mutaflow/README.md#mutaflow-vs-next-safe-action).

### Mutaflow vs Handwritten Server Action Glue

Handwritten glue is flexible, but it usually scatters mutation behavior across:
- server action bodies
- optimistic client state
- retries and cancellations
- cache invalidation calls
- logging and error handling

Mutaflow trades some raw freedom for a more inspectable and reusable mutation system.

## Examples

- [examples/basic/README.md](examples/basic/README.md)
- [examples/next-app/README.md](examples/next-app/README.md)
- [examples/published-next-app/README.md](examples/published-next-app/README.md)

## Release Readiness

- release checklist: [RELEASING.md](RELEASING.md)
- versioning discipline: [VERSIONING.md](VERSIONING.md)
- release history: [CHANGELOG.md](CHANGELOG.md)

## Repository Notes

The repo uses `packages/` intentionally so the runtime and ecosystem packages can evolve together.

See also:
- [POSITIONING.md](POSITIONING.md)
- [MVP_API.md](MVP_API.md)
- [ECOSYSTEM_ROADMAP.md](ECOSYSTEM_ROADMAP.md)
- [CONTRIBUTING.md](CONTRIBUTING.md)
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
