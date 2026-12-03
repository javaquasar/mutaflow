# mutaflow

[![CI](https://github.com/javaquasar/mutaflow/actions/workflows/ci.yml/badge.svg)](https://github.com/javaquasar/mutaflow/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

Mutation orchestration for Next.js Server Actions.

Mutaflow helps with the layer after an action already exists:
- optimistic UI
- rollback and reconcile
- invalidation and consistency
- mutation lifecycle hooks and middleware
- Next cache integration

## Install

```bash
npm install mutaflow
```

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

## Why Mutaflow

Mutaflow is aimed at teams that like Server Actions but do not want mutation logic to dissolve into ad hoc glue code.

It gives one place to describe:
- optimistic apply
- rollback
- reconcile
- invalidation
- consistency policy
- retries and cancellation
- lifecycle hooks

## Visuals

### Devtools Overview

![Mutaflow Devtools Overview](https://raw.githubusercontent.com/javaquasar/mutaflow/main/docs/assets/devtools-overview.svg)

### Devtools Inspector

![Mutaflow Devtools Inspector](https://raw.githubusercontent.com/javaquasar/mutaflow/main/docs/assets/devtools-inspector.svg)

## Comparison

### Mutaflow vs `next-safe-action`

`next-safe-action` helps define and invoke safe actions.

Mutaflow helps orchestrate the mutation lifecycle after the action exists.

Use Mutaflow when you need:
- optimistic mutations
- rollback and reconcile
- invalidation and consistency
- lifecycle hooks
- mutation devtools
- mutation test helpers

### Mutaflow vs Handwritten Server Action Glue

Handwritten glue gives total freedom, but usually spreads mutation behavior across multiple places.

Mutaflow centralizes that behavior in flow definitions and gives you a more inspectable system.

## Key Surfaces

- `mutaflow`
- `mutaflow/react`
- `mutaflow/next`
- `mutaflow/next/server`
- `mutaflow/next-safe-action`
- `mutaflow/otel`: OpenTelemetry sink for the mutation event log
- `mutaflow/sentry`: Sentry sink for the mutation event log

## Ecosystem

- `@mutaflow/devtools`
- `@mutaflow/testkit`

## Examples

- consumer demo: [examples/published-next-app/README.md](https://github.com/javaquasar/mutaflow/blob/main/examples/published-next-app/README.md)
- concepts guide: [docs/CONCEPTS.md](https://github.com/javaquasar/mutaflow/blob/main/docs/CONCEPTS.md)

## Status

`v0.1.2` continues the early-adopter release line with clearer docs and a published-package consumer demo.
