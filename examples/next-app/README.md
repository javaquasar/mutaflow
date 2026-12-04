# Next App Example

A full App Router example for Mutaflow.

## What it shows

- real Next.js App Router structure
- a real server action in [app/actions.ts](app/actions.ts)
- one mutation definition in [lib/todos.mutation.ts](lib/todos.mutation.ts) with `defineMutation` (experimental): the name, a zod input schema and the cache contract. `createMutationAction(createTodo, ...)` validates the input again on the server and applies the contract; `createTodo.client(...)` builds the flow that reports the same invalidations and validates the form with the same schema
- a form submitted through `useFlowForm` in [app/_components/TodoExperience.tsx](app/_components/TodoExperience.tsx): `<form action>` with `useActionState`, field errors from the schema and from the server, and optimistic UI. The todo list comes from the Server Component, and the optimistic item is layered on top with React `useOptimistic`
- the list is cached with the `todos.list` tag ([lib/data.ts](lib/data.ts)), which the contract revalidates, so the real todo replaces the optimistic one in the same transition
- a flow defined in [lib/flows.ts](lib/flows.ts)
- a reusable invalidation registry built on `mutaflow/next`
- `consistency.immediate(...)` for read-your-own-writes behavior
- event-driven mutation tracking and a richer devtools panel

## Files to start with

- [lib/todos.mutation.ts](lib/todos.mutation.ts)
- [app/page.tsx](app/page.tsx)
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

## Notes

This example uses a tiny in-memory server-side data module in [lib/data.ts](lib/data.ts) so the focus stays on Mutaflow and not on database setup.

If your app uses `next-safe-action`, the corresponding Mutaflow helper API lives at `mutaflow/next-safe-action`.

