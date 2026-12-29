# Mutaflow Next.js Example

> **On CodeSandbox:** open **Preview: 3000**. The other one it offers, 2222, is a port of CodeSandbox itself and answers "502 Bad Gateway".

A todo list in Next.js 16 with an optimistic insert, a rollback when the server refuses, form errors from the client and the server, and the devtools panel. The data lives in memory, so it needs no database or account.

## Start From It

```bash
npx create-next-app@latest my-app -e https://github.com/javaquasar/mutaflow/tree/main/examples/published-next-app
cd my-app
npm run dev
```

Then open [http://localhost:3000](http://localhost:3000).

Or try it without installing anything:

[![Open in CodeSandbox](https://codesandbox.io/static/img/play-codesandbox.svg)](https://codesandbox.io/p/devbox/github/javaquasar/mutaflow/tree/main/examples/published-next-app)

## What to Try

- `Fast success`: the optimistic item appears, then the refreshed server list replaces it.
- `Slow success`: the optimistic item stays visible long enough to inspect the devtools timeline.
- `Server error`: the action returns `actionFailure`, the optimistic item rolls back and the message is shown under the form.
- An empty title is rejected in the browser; a title that already exists is rejected by the server as a field error.

## Where to Look

| File | What it holds |
|---|---|
| `lib/todos.mutation.ts` | the mutation, defined once: name, input schema, and what to refresh after a success |
| `app/actions.ts` | the server action, built from that definition with `createMutationAction` |
| `lib/flows.ts` | the client flow: the same definition plus the optimistic update |
| `lib/data.ts` | the data, in memory, read under the tag the mutation refreshes |
| `app/_components/TodoShowcase.tsx` | the form and the list, on `useFlowForm` |
| `app/_components/Providers.tsx` | the settings every hook shares, here the event store that the devtools read |
| `app/_components/DevtoolsPane.tsx` | the devtools panel |

## Make It Yours

1. Replace the list in `lib/data.ts` with your database.
2. Remove `mode` from the input, the action and the form: it only lets the demo choose how the server answers.
3. Keep `app/_components/DevtoolsPane.tsx` for development, or delete it with `@mutaflow/devtools`.
4. Delete `.codesandbox/` and `allowedDevOrigins` in `next.config.mjs` unless you use CodeSandbox. The check for the repository root there is for this example inside Mutaflow's repository.

Next: the [tutorial](https://javaquasar.github.io/mutaflow/guide/tutorial) builds a smaller version of this app step by step, [Concepts](https://javaquasar.github.io/mutaflow/guide/concepts) explains what a run does, and the [production checklist](https://javaquasar.github.io/mutaflow/guide/production) covers authorization, retries and the rest.

## For Mutaflow's Maintainers

This example installs `mutaflow` and `@mutaflow/devtools` from npm, not from the workspace, and CI builds it that way: it checks the install path users get. [examples/next-app](https://github.com/javaquasar/mutaflow/tree/main/examples/next-app) is the one for developing the repository.

To try unpublished packages, build and pack them from the repository root, then install the tarballs here. Use the versions in `packages/*/package.json`:

```powershell
npm run build
npm pack --workspace mutaflow --workspace @mutaflow/devtools --pack-destination $env:TEMP
npm install --no-save "$env:TEMP\mutaflow-1.9.0.tgz" "$env:TEMP\mutaflow-devtools-1.9.0.tgz"
```

On CodeSandbox it runs in a Devbox, a Linux VM: `.codesandbox/tasks.json` installs from npm and starts `npm run dev`, and the app is on port 3000. The Next.js issue badge there may show that `csb-sw.js` could not be registered: that is CodeSandbox's own service worker, not the app.
