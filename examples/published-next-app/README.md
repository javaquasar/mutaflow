# Published Next App Example

This example consumes the published npm packages instead of the local workspace packages.

[![Open in CodeSandbox](https://codesandbox.io/static/img/play-codesandbox.svg)](https://codesandbox.io/p/devbox/github/javaquasar/mutaflow/tree/main/examples/published-next-app)

On CodeSandbox it runs in a Devbox, a Linux VM: `.codesandbox/tasks.json` installs from npm and starts `npm run dev`, and the preview opens on port 3000. No account is needed to open it. The Next.js issue badge there may show that `csb-sw.js` could not be registered: that is CodeSandbox's own service worker, not the app.

## What It Shows

- `mutaflow` and `@mutaflow/devtools` 1.2.0 installed from npm
- a real Next.js 16 App Router page and Server Action, with `updateTag` for read-your-own-writes
- `useFlowForm` on a plain `<form action>`, with field errors from the client and the server
- optimistic insert through React `useOptimistic` over Server Component data
- a flow contract shared by the server action (`withFlowContract`) and the client flow
- expected failures returned with `actionFailure`, so their messages survive production builds
- a visual devtools panel for understanding the mutation lifecycle

## Best Entry Point

If you want to understand the architecture before running the app, read:

- [docs/CONCEPTS.md](../../docs/CONCEPTS.md)

That document explains:

- what a flow is
- how optimistic updates work
- when rollback happens
- how reconcile differs from invalidation
- how `mutaflow/next/server` connects to Next cache APIs
- how devtools and testkit observe the same runtime

## Install

From the root of a clone of the repository:

```powershell
cd examples/published-next-app
npm install
```

## Run

```powershell
npm run dev
```

Then open:

- [http://localhost:3000](http://localhost:3000)

## Demo Scenarios

Try these from the page:

- `Fast success`: the optimistic item appears, then the revalidated server list replaces it.
- `Slow success`: the optimistic item stays visible long enough to inspect the devtools timeline.
- `Server error`: the action returns `actionFailure`, the optimistic item rolls back and the message is shown under the form.
- An empty title is rejected on the client; a title that already exists is rejected by the server as a field error.

## Before a Release Is Published

To try unpublished packages, build and pack them from the repository root, then install the tarballs here. Use the versions in `packages/*/package.json`:

```powershell
npm run build
npm pack --workspace mutaflow --workspace @mutaflow/devtools --pack-destination $env:TEMP
npm install --no-save "$env:TEMP\mutaflow-1.2.0.tgz" "$env:TEMP\mutaflow-devtools-1.2.0.tgz"
```

## Why This Example Exists

The workspace example in [examples/next-app](../next-app/README.md) is useful for developing the repo itself.

This example proves the public install story:

- install from npm
- build in a consumer app
- run in the browser
- inspect real flows with published packages
