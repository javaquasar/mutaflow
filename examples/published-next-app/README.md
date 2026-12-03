# Published Next App Example

This example consumes the published npm packages instead of the local workspace packages.

## What It Shows

- `mutaflow` and `@mutaflow/devtools` 0.2 installed from npm
- a real Next.js App Router page and Server Action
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

## Next.js Version

This example stays on Next.js 15 until a mutaflow release that supports Next.js 16 is on npm: with Next.js 16, `mutaflow@0.2.0` reports a type error for `revalidateTag`. [examples/next-app](../next-app/README.md) already runs on Next.js 16.

## Install

```powershell
cd C:\Workspace\prj\react\mutaflow\examples\published-next-app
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

To try unpublished packages, build and pack them from the repository root, then install the tarballs here:

```powershell
npm run build
npm pack --workspace mutaflow --workspace @mutaflow/devtools --pack-destination $env:TEMP
npm install --no-save "$env:TEMP\mutaflow-0.2.0.tgz" "$env:TEMP\mutaflow-devtools-0.2.0.tgz"
```

## Why This Example Exists

The workspace example in [examples/next-app](../next-app/README.md) is useful for developing the repo itself.

This example proves the public install story:

- install from npm
- build in a consumer app
- run in the browser
- inspect real flows with published packages
