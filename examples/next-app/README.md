# Next App Example

A full App Router example for Mutaflow.

## What it shows

- real Next.js App Router structure
- a real server action in [app/actions.ts](app/actions.ts)
- a shared flow contract in [lib/todo-contract.ts](lib/todo-contract.ts): the server action applies it with `withFlowContract`, and the client flow reports the same invalidations
- a form submitted through `useFlowForm` in [app/_components/TodoExperience.tsx](app/_components/TodoExperience.tsx): `<form action>` with `useActionState`, a field error for an empty title, and optimistic UI. The todo list comes from the Server Component, and the optimistic item is layered on top with React `useOptimistic`
- the list is cached with the `todos.list` tag ([lib/data.ts](lib/data.ts)), which the contract revalidates, so the real todo replaces the optimistic one in the same transition
- a flow defined in [lib/flows.ts](lib/flows.ts)
- a reusable invalidation registry built on `mutaflow/next`
- `consistency.immediate(...)` for read-your-own-writes behavior
- event-driven mutation tracking and a richer devtools panel

## Files to start with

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

