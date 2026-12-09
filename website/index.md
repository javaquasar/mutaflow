---
layout: home

hero:
  name: Mutaflow
  text: Mutations that survive real users
  tagline: Optimistic UI, retries, conflicts, offline queues and cache invalidation for React and Next.js. Declared once per mutation, tested like code.
  actions:
    - theme: brand
      text: Get Started
      link: /guide/getting-started
    - theme: alt
      text: Try the Live Demo
      link: /demo
    - theme: alt
      text: Why Mutaflow
      link: /guide/introduction

features:
  - title: One definition, both sides
    details: defineMutation holds the name, the input schema and the cache contract. The server action applies it, and the client reports exactly what was refreshed. The ESLint plugin and a CLI catch drift in CI.
    link: /features/mutations
  - title: Correct when users are not careful
    details: Double clicks, autosave, lost answers, stale edits, going offline, a second tab. Each one is a line in the flow, not a bug report.
    link: /features/concurrency
  - title: Optimistic UI that never lies
    details: Each run is a layer over the confirmed data. Fresh data keeps runs in flight on top, and a failed run removes only its own layer. Works on Server Component data, TanStack Query and SWR.
    link: /features/optimistic-layers
  - title: Safe to retry
    details: Every run carries a mutation id. The server applies it once, a retry gets the stored answer, and a stale edit becomes a conflict you can merge.
    link: /features/idempotency
  - title: Every run, visible and replayable
    details: An event log feeds devtools, OpenTelemetry and Sentry. Record a race in the browser and replay it as a test, or let fuzzRaces try hundreds of orderings.
    link: /features/record-replay
  - title: Fits the stack you have
    details: Server Actions, next-safe-action, React Router 7, TanStack Start, React Native. Adopt it one mutation at a time; createFlow and runFlow are 5.7 kB gzip.
    link: /features/comparison
---

## The rest of the mutation

Calling a Server Action takes one line. The rest of the work starts when users click twice, lose the connection halfway through a save, edit in two tabs, or change a record a colleague just changed. Usually that work ends up spread across components as flags, timers and `revalidateTag` strings. In Mutaflow it is one definition:

```ts
// lib/todos.mutation.ts: shared by the server and the client
export const renameTodo = defineMutation<{ id: string; title: string }, Todo>({
  name: "renameTodo",
  input: z.object({ id: z.string(), title: z.string().trim().min(1, "Title is required") }),
  consistency: ({ result }) => consistency.immediate({ tags: [tags.todos.byId(result.id)] }),
});

// app/actions.ts: validated, applied once per mutation id, then the cache contract
export const renameTodoAction = createMutationAction(
  renameTodo,
  async (input) => db.todos.rename(input),
  { revalidateTag, updateTag, revalidatePath },
  { idempotency: { store } },
);

// lib/flows.ts: optimistic, and one run per todo at a time
export const renameTodoFlow = renameTodo.client(renameTodoAction, {
  concurrency: { mode: "queue", key: (input) => input.id },
  optimistic: optimistic.update<{ id: string; title: string }, Todo>({
    match: (todo, input) => todo.id === input.id,
    update: (todo, input) => ({ ...todo, title: input.title }),
  }),
});

// A component: a retry after a lost answer sends the same mutation id, so the server renames once
const rename = useFlow(renameTodoFlow, { retries: 2 });
```

## Is it for you?

**Yes**, if your app has many mutations and users who should not lose work: dashboards, admin panels, collaborative editors, apps used on phones and poor networks, buttons that must not charge twice.

**Not needed** for a form that posts and reloads the page; a plain Server Action is enough. For caching reads, keep TanStack Query or SWR: Mutaflow handles the mutations and writes its optimistic updates into their caches. See [how it compares](/features/comparison).

**Stable:** 1.0 freezes the API under semantic versioning and a [written deprecation policy](/migration/stability). Every package is published from CI with npm provenance.
