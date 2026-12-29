# Changelog

All notable changes to this project will be documented in this file.

## 1.9.0

The settings that every hook of an app shares are written once. All four packages are released at 1.9.0, as they move together; only `mutaflow` changed.

### Added

- **`<MutaflowProvider>`** in `mutaflow/react`: the `store`, `events`, `outbox`, `retries`, `refresh`, `faults` and `cancelOnUnmount` of every hook below it, in one place. An option passed to a hook wins. An outbox given this way is used only by the flows it was created with.
- `useResource(target)`, `useMutationState(flow)`, `useFlowState("name")`, `useMutationEvents()` and `useOutbox()` work without a store below a provider.
- `FlowRunJournal.accepts(flowName)` (optional): whether a journal can run a flow again. `createMutationOutbox` has it.
- The documentation site has [llms.txt](https://javaquasar.github.io/mutaflow/llms.txt), a short guide to the API for AI assistants, and [llms-full.txt](https://javaquasar.github.io/mutaflow/llms-full.txt), all of the documentation in one file.

## 1.8.0

One change shows at once everywhere the item is: in every list, on its page, in a counter. All four packages are released at 1.8.0, as they move together; only `mutaflow` changed.

### Added

- **One change on several resources.** `optimistic.also: (input) => [...]` lists the other resources of the store a change shows on, such as the page of an item next to its list. They are confirmed and rolled back together, and an outbox keeps and restores them together. `optimistic.patch(target, apply)` writes one such update, typed by its target.
- `mutaflow/query`: `queriesTarget(queryKey)`, every query whose key starts with `queryKey` as one optimistic target, e.g. a list under each of its filters. A query that is added while the change is on its way shows it too.
- `optimistic.apply` gets the resource it is called for as a third argument when the run has a store.
- A recipe, [One Change, Several Queries](docs/recipes/several-queries.md).

### Fixed

- `mutaflow/query`: showing an optimistic update, or taking it back, made the query look freshly loaded. With a `staleTime`, a query that had been invalidated could then stay out of date. Its age and its invalidation now stay as they were.
- `mutaflow/query`: a run that ended after `queryClient.clear()`, e.g. at sign-out, put the data it had changed back into the cache.

## 1.7.0

A change survives the page it was made on. The default of the React hooks changed: read the first entry if you relied on a run being cancelled when its component unmounts. All four packages are released at 1.7.0, as they move together; only `mutaflow` changed.

### Changed

- **A change is saved also when the user leaves the page right after it.** `useFlow`, `useOptimisticFlow` and `useFlowForm` cancelled their runs in flight when the component unmounted. A request over HTTP was aborted, a run that lost its connection was not retried, a change waiting in an undo window or for typing to pause was never sent, and the outbox dropped its entry, all without an error. A run now goes on without the component, with its retries and invalidations. The callbacks of the hook are still not called after the component unmounted. Pass `cancelOnUnmount: true` to a hook for the old behavior, e.g. for a preview or a search.

### Fixed

- `useOptimisticFlow`: a navigation waited until the undo window of a run ended, because React holds other transitions back during an async one. In the Next.js example, a link clicked right after a delete took over 3 seconds. The transition now starts when the window ends.
- `useOptimisticFlow`: a run in flight does not hold back the next navigations once its component is gone. React keeps other transitions waiting for an async one, so a router could stay on a page until the server answered.

## 1.6.3

A fix for `mutaflow/query` and `mutaflow/swr`, found by a new example app. All four packages are released at 1.6.3, as they move together; only `mutaflow` changed.

### Added

- An example app for TanStack Query, [examples/tanstack-query-app](examples/tanstack-query-app): one list twice, with mutaflow and with `useMutation`, and buttons that refuse a change, lose an answer, or go offline.

### Fixed

- `mutaflow/query` and `mutaflow/swr`: an optimistic update for a query that had not loaded yet, such as a queued change after an offline reload, was written as the data of the query. The page showed a list of one, and with a `staleTime` the real list was not fetched until that ran out. The update now waits and shows when the data lands, also when a persisted cache is restored. With these two stores, `optimistic.apply` is no longer called without data.

## 1.6.2

A shorter README on npm. All four packages are released at 1.6.2, as they move together; their code did not change.

### Changed

- The README of `mutaflow` is a short overview with a quick start. The details of every feature moved to [docs/FEATURES.md](docs/FEATURES.md) and stay on the documentation site, at the same addresses.

## 1.6.1

The packages install on Node.js 22 without a warning. All four packages are released at 1.6.1, as they move together; their code did not change.

### Changed

- Node.js 22.12 and later is supported again; since 0.8 the packages asked for Node 24. The code did not need a change, and CI runs the tests on 22.12.0, 24 and 26. Node 22 is supported until its end of life in April 2027.

## 1.6.0

The offline outbox on a shared browser and across deployments. If people sign in to your app, set `owner`. All four packages are released at 1.6.0, as they move together; only `mutaflow` changed.

### Added

- `owner` in `createMutationOutbox`: a queued change is sent and shown only while the user who made it is signed in. Set it in any app with a sign-in: without it, a change Ann queued offline is sent as Bob when Bob signs in on the same browser.
- `version` and `upgrade` in `createMutationOutbox`: a change queued before a deployment that changed the input schema is brought into the new shape. The server refused it before, and it was lost.
- `onFailure` in `createMutationOutbox`: called for a queued change that the server refused, with its input. Such a change used to disappear without a word outside the event log.

### Fixed

- `flush()` counted a queued change as `settled` when its run ended before it was sent, for example because `optimistic.apply` threw. It is still queued, so it counts as `waiting`.

## 1.5.0

`mutaflow/saga` and the stores of `mutaflow/postgres` are stable, and every way to connect to `mutaflow/realtime` catches up on what a page missed. All four packages are released at 1.5.0, as they move together; only `mutaflow` changed.

### Added

- `since` works with WebSockets, Pusher and Ably: a page also gets what changed between its render and its connection. For WebSockets pass the request's URL, `hub.webSocket(socket, { url: request.url })`; for `pusherSource` and `ablySource` pass `catchUpUrl`, the route of `hub.pollResponse`. With Pusher, the page also gets what it missed while it was disconnected.

### Changed

- `mutaflow/saga` is stable, and so is `mutaflow/postgres` except what carries realtime invalidations (`createPostgresInvalidationTransport`, `createPostgresInvalidationLog`, `splitForNotify` and their types), which waits for `mutaflow/realtime`. From now on they break only in a major release.

### Fixed

- `createRedisInvalidationTransport` reports a gap only once its subscription is live, and also after the first one. A message published between a reconnect and the end of SUBSCRIBE was lost after browsers had refreshed already. The subscriber publishes a short probe on the channel to find out; no change to your `RedisSubscribe` function is needed. Pages connected in the first moment of a server refresh once.

## 1.4.0

Fixes from running `mutaflow/postgres`, `mutaflow/saga` and `mutaflow/realtime` together in one app, on two servers and a real Postgres. All four packages are released at 1.4.0, as they move together; only `mutaflow` changed.

### Added

- `examples/postgres-app`: a shop on several servers and one Postgres, without Redis. A purchase is a saga with idempotent retries, and other customers' pages follow over LISTEN/NOTIFY or by polling. Its end-to-end tests run two servers, drop every database connection, and kill a server right after the charge.

- `hub.position()` and `since` in `subscribeToInvalidations` (`mutaflow/realtime`): a page also gets the changes made between its render on the server and the connection of its browser. Without them such a change showed only with the next one, or after a reload.

### Changed

- `createPostgresInvalidationTransport` reports a gap once it listens for the first time: messages sent before that are lost. Pages connected in the first moment of a server refresh once.
- `broadcast` is also called after a failure, with the tags of `invalidateOnFailure`, when the mutation has it. Another user's page that showed an item as taken by a purchase kept showing that after the purchase was undone.

### Fixed

- The outbox no longer drops a change that was answered with `"mutation_in_progress"`: it stays queued and is sent again. When a server died during a call, a retry that came before `pendingTtlMs` was over got this answer, and the change was forgotten half done, for example with the card charged and no order. A queued change that is `"rate_limited"` when it is sent again stays too, and waits at least `retryAfterMs`.
- A saga step that returns nothing counts as done with a store that writes JSON (Redis, Postgres). Its result was lost in the store, so a retry ran the step again, or did not undo it after a failure.
- `createPostgresInvalidationTransport` with a function that connects: a dropped connection could end the Node process. `pg` may report two errors for one lost connection, and the second one had no listener. Dropped connections are now closed too.
- `ensurePostgresSchema` no longer fails when several servers start at the same moment on a database without the tables.

## 1.3.0

The server decides what the client sees of a result. All four packages are released at 1.3.0, as they move together; only `mutaflow` changed.

### Added

- `output` in `defineMutation`: a schema of what the server action may send back. The client gets the schema's value instead of whatever the handler returned, so a database row does not carry a `passwordHash` to the browser; `idempotency` stores that value too. A result that does not match is not sent, and the change still counts as made: the caches are refreshed, a retry does not repeat it, and the client gets the new failure code `"invalid_output"`. A `switch` over `MutaflowFailureCode` that TypeScript checks for completeness needs a case for it.
- A working Next.js app in one command: `npx create-next-app@latest my-app -e https://github.com/javaquasar/mutaflow/tree/main/examples/published-next-app`. It is in the README, the tutorial and Getting Started.

### Changed

- `examples/published-next-app` is written to be started from: it uses `defineMutation` with a zod schema and tags from the registry instead of a separate contract and tag strings, its README says what each file is for and what to remove, and it is on 1.2.2.

### Fixed

- `examples/published-next-app` on a narrow screen: the devtools panel covered the form. They are now one under the other.

## 1.2.2

One fix, and an easier start for new users. All four packages are released at 1.2.2, as they move together; only `mutaflow` changed.

### Fixed

- `invalidateOnFailure` is no longer applied when `authorize` or a `precondition` throws a `FlowActionError`. It was treated as a failure of the handler, which had not run; a check that returned its failure was already right. The answer to the client is the same as before.

### Changed

- The README on npm links the tutorial and the CodeSandbox example at the top.

## 1.2.1

Corrects the documentation of 1.2.0 for TanStack Router and TanStack Start, found by building the first TanStack Start app with the library, `examples/tanstack-start-app`. No code changed. All four packages are released at 1.2.1, as they move together.

### Added

- `examples/tanstack-start-app`: the app of `examples/react-router-app` on TanStack Start, with the same end-to-end tests in CI.

### Fixed

- The documentation of `refresh` in 1.2.0 showed `router.invalidate()` for TanStack Router. It resolves before the loaders have run, so the page still showed the old data for a moment; it is `router.invalidate({ sync: true })`.
- The TanStack Start example of `mutaflow/http` used `createServerFileRoute`, which TanStack Start no longer has.

## 1.2.0

Mutations over HTTP next to a router with loaders, found by building the first React Router app with the library, `examples/react-router-app`. All four packages are released at 1.2.0, as they move together; only `mutaflow` changed.

### Added

- `refresh` on `useOptimisticFlow` and `useFlowForm`: loads the page's data again when the action does not do it itself, such as `revalidate` from React Router's `useRevalidator()` for an action over HTTP. It is called after each successful run, and after an outbox sent a queued one, and the optimistic update stays until its promise resolves. Calling `revalidate()` in `onSuccess` instead shows the old data for as long as the loaders take.
- `examples/react-router-app`: a form that works without JavaScript, checkboxes, renames with conflicts and an offline outbox over `mutaflow/http`, with end-to-end tests in CI.

### Fixed

- The documentation of `mutaflow/http` said that React Router and TanStack Router reload their loaders after an action on their own. They do not after a `fetch`, so a saved item disappeared from the page until the next navigation; `refresh` is the way to load them.
- It also said that a form posted to a `createMutationHandler` route works before JavaScript loads. The browser would show the JSON answer; the documentation now has the page action that reads it.

## 1.1.0

Two additions for mutations whose failure changes data too, found while building the checkout saga of `examples/next-app`. All four packages are released at 1.1.0, as they move together; only `mutaflow` changed.

### Added

- `result.mutationId` on every run result: the id the server action got as `context.mutationId`, the same for every retry, and for a run that `coalesce` merged into another, that run's id. A page can ask the server about the run, such as the steps of a saga, without reading the event store.
- `invalidateOnFailure` in a flow contract and in `defineMutation`: what to invalidate when the handler of the server action returns a failure or throws a `FlowActionError`, such as a saga that undid its steps. It is applied on the server, with `updateTag` when it is bound. A call refused before the handler ran (`ctx`, `authorize`, `rateLimit`, `precondition`, input validation) invalidates nothing, and a cache error while applying it is logged without replacing the failure. The client flow does not report these invalidations. The type of its argument is exported as `FailureContext`.

### Changed

- The checkout of `examples/next-app` uses both instead of reading the mutation id from the events and calling `updateTag` in the handler.

## 1.0.0

The first stable release: `npm install mutaflow`. The stable APIs and wire protocol version 1 are frozen under [STABILITY](docs/STABILITY.md): from now on a stable API breaks only in a major release, after a deprecation. Thirteen release candidates over the `next` dist-tag tried it in the examples and in apps; this section sums them up, and the sections below have the details. Since 1.0.0-rc.12, `createActionClient` is marked experimental, `mutaflow/saga` keeps each user's progress apart and takes typed failure codes, and one realtime reconnect is fixed (below). All four packages are released at 1.0.0; `@mutaflow/devtools` and `@mutaflow/testkit` require `mutaflow` `^1.0.0`.

### Upgrading from 0.8

- The APIs 0.8 deprecated are removed (rc.0); [the upgrade guide](docs/migration/from-0.8.md) names the replacement of each. An app without deprecation warnings on 0.8 needs no change for them.
- `FlowRunResult` is a union on `status`, so a successful result has its `data` (rc.2).
- Over HTTP, a failure with code `"unauthorized"` is a 401, not a 400 (rc.5).
- The peer dependencies have upper bounds (rc.0).

### Added since 0.8

- Run callbacks on the React hooks: `onSuccess`, `onError` and `onSettled` on the hook and on `run` (rc.4).
- A typed server context, `ctx`, passed to `authorize`, `rateLimit`, `idempotency` and the handler, and forms that work before JavaScript has loaded (rc.5).
- Failure codes declared with the mutation and typed on both sides, `actor` in audit entries, and recipes for react-hook-form and TanStack Form (rc.6).
- `createActionClient`, experimental, for what an app's server actions share (rc.7, merged field by field since rc.12).
- `waitOnRateLimit`, to wait out a server rate limit and send the run again with the same mutation id (rc.8).
- `handleError`, to report an unexpected server error and answer with a message the user can read (rc.9).
- `getFormErrors`, for forms with their own library (rc.10).
- `after`, to run the audit write and the realtime broadcast after the response is sent (rc.11).

### Added

- `mutaflow/saga` takes the failure codes of the mutation: `defineSaga<Input, Result, "out_of_stock">`, so a saga fits the handler of a mutation with typed codes. Before, its failures had a plain string code, which such a handler refuses. Found by using sagas in `examples/next-app`.

### Changed

- `createActionClient` and its types `ActionClient`, `ActionClientOptions` and `ActionClientMutationOptions` are marked `@experimental`: added in rc.7 and changed in rc.12, they have been used only in the examples so far. Their options may still change in a 1.x minor release; they become stable once used in real apps for a minor release, as [STABILITY](docs/STABILITY.md) describes. Nothing changes in the code; `createMutationAction` stays the stable way to write the same action.

### Fixed

- `mutaflow/saga`: the progress of a saga was kept under its mutation id alone. Mutation ids come from the client, so a call with another user's id got that user's result, and its own saga did not run, even with a scoped idempotency key. The runner and `status` now take a `scope`, usually the user, as `idempotency.scope` does: `runCheckout(input, { mutationId, scope: user.id })`. Without one, keys are the same as before. Found by using sagas in `examples/next-app`.
- `mutaflow/realtime`: a page whose stream dropped before it had received a message missed what was published while it was down. EventSource sends `Last-Event-ID` only after a message with an id, so the reconnect looked like a new page. A stream now starts with its position, an `id:` line without an event, and the browser reconnects from there. A page that reconnects from a message the buffer no longer keeps, but after which every message is kept, now gets those messages instead of a reset. Found by using realtime in `examples/next-app`.

## 1.0.0-rc.12

The thirteenth release candidate of 1.0, under the `next` dist-tag: `npm install mutaflow@next`. It fixes what using the rc.6–rc.11 server APIs in `examples/next-app` found: `createActionClient` merges `idempotency`, `audit` and `rateLimit` field by field, and a handled unexpected error is audited as `error`. All four packages are released at 1.0.0-rc.12; `@mutaflow/devtools` and `@mutaflow/testkit` require `mutaflow` `^1.0.0-rc.12`.

### Changed

- `createActionClient`: `idempotency`, `audit` and `rateLimit` are merged field by field, between the client and an action and between a client and `extend`, instead of the action's object replacing the client's. The client can give the shared part (`rateLimit: { limiter, key }`) and each action only what differs (`rateLimit: { limit: 5, windowMs: 10_000 }`). An action whose merged options miss a required field throws when it is created. Before, an action had to repeat the client's `store` to change one field.

### Fixed

- A call whose unexpected error `handleError` answered with an `actionFailure` was audited as `outcome: "failure"`, so bugs looked like expected failures in the audit log. It is now `outcome: "error"`, with the code of the answer.
- The docs of `rateLimit.key` now say that limits are counted per action (`mutaflow:rate:<action>:<key>`): the key needs no action name.

## 1.0.0-rc.11

The twelfth release candidate of 1.0, under the `next` dist-tag: `npm install mutaflow@next`. It adds an `after` option: pass `after` from `next/server` and the audit write and the realtime broadcast run after the response is sent. The change is additive. All four packages are released at 1.0.0-rc.11; `@mutaflow/devtools` and `@mutaflow/testkit` require `mutaflow` `^1.0.0-rc.11`.

### Added

- `after` option on `createMutationAction`, `withFlowContract`, `createMutationHandler` and `createActionClient`: pass `after` from `next/server` and the audit write and the realtime `broadcast` run after the response is sent, so the user does not wait for them. The entry and the message are the same; a task that throws is logged. Without it they run before the action answers, as before.

## 1.0.0-rc.10

The eleventh release candidate of 1.0, under the `next` dist-tag: `npm install mutaflow@next`. It exports `getFormErrors`, the mapping from a failed submission to field and form errors, for forms with their own library. The change is additive. All four packages are released at 1.0.0-rc.10; `@mutaflow/devtools` and `@mutaflow/testkit` require `mutaflow` `^1.0.0-rc.10`.

### Added

- `getFormErrors(error, mutation?)` in `mutaflow`: the errors of a failed submission as `{ fieldErrors, formErrors }`, from a server failure (`actionFailure` or `FlowActionError`), a `FlowFormValidationError` or next-safe-action validation errors; `undefined` for anything else. The mapping `useFlowForm` and `createFormAction` use, exported for forms with their own library; the react-hook-form and TanStack Form recipes now use it. With the mutation, the field names are typed. New type `FormErrors`.

## 1.0.0-rc.9

The tenth release candidate of 1.0, under the `next` dist-tag: `npm install mutaflow@next`. It adds `handleError`, which reports an unexpected server error and can answer with an `actionFailure` the user can read instead of Next.js's hidden message. The change is additive. All four packages are released at 1.0.0-rc.9; `@mutaflow/devtools` and `@mutaflow/testkit` require `mutaflow` `^1.0.0-rc.9`.

### Added

- `handleError` on `createMutationAction`, `withFlowContract`, `createMutationHandler` and `createActionClient`: called with an unexpected error and the call's details (`action`, `input`, `mutationId`, `ctx`). Return an `actionFailure` to answer with it instead of the error, whose message Next.js hides in production; return nothing to rethrow. Expected failures and Next.js control-flow errors (`redirect()`, `notFound()`) never reach it.

### Fixed

- A Sentry test could fail about once in a thousand runs, when an id or a time in the event happened to contain the test's card number.

## 1.0.0-rc.8

The ninth release candidate of 1.0, under the `next` dist-tag: `npm install mutaflow@next`. It lets a flow wait out a server rate limit (`waitOnRateLimit`) and send the run again with the same mutation id. The change is additive. All four packages are released at 1.0.0-rc.8; `@mutaflow/devtools` and `@mutaflow/testkit` require `mutaflow` `^1.0.0-rc.8`.

### Added

- Flows can wait out a rate limit: with `waitOnRateLimit: true`, a run answered with code `"rate_limited"` and `retryAfterMs` keeps its optimistic update, waits that long and calls the action again with the same mutation id, at most 10 s at a time and twice per run (`{ maxWaitMs, maxWaits }` change that). A longer wait ends the run with the failure, as before; cancelling during the wait cancels the run.

## 1.0.0-rc.7

The eighth release candidate of 1.0, under the `next` dist-tag: `npm install mutaflow@next`. It adds an action client, `createActionClient`, which shares the cache bindings, context and options of an app's server actions, with `extend` to chain contexts. The change is additive. All four packages are released at 1.0.0-rc.7; `@mutaflow/devtools` and `@mutaflow/testkit` require `mutaflow` `^1.0.0-rc.7`.

### Added

- An action client: `createActionClient({ cache, audit, ... })` in `mutaflow/next/server` shares the cache bindings, `ctx` and options of an app's server actions, and `client.mutation(mutation, handler, options)` makes each action, like `createMutationAction`. `client.extend({ ctx: (ctx) => ({ ...ctx, admin }) })` chains contexts, typed; a failure from any of them ends the call. An action's options replace the client's, except `authorize`, which runs the client's first. New types `ActionClient`, `ActionClientOptions` and `ActionClientMutationOptions`.

## 1.0.0-rc.6

The seventh release candidate of 1.0, under the `next` dist-tag: `npm install mutaflow@next`. It adds failure codes declared with the mutation and typed on both sides, `actor` in audit entries, and recipes for react-hook-form and TanStack Form. The changes are additive. All four packages are released at 1.0.0-rc.6; `@mutaflow/devtools` and `@mutaflow/testkit` require `mutaflow` `^1.0.0-rc.6`.

### Added

- Typed failure codes: `defineMutation<Input, Result, "title_taken" | "too_many_todos">` declares the codes the server action may fail with. `createMutationAction` and `createMutationHandler` refuse a handler that returns another code (mutaflow's own are always allowed), and `isFlowActionError(error, mutation)` types `error.code` as the declared codes plus mutaflow's own on the client. Types only; without the third type argument any code goes, as before. New types `MutaflowFailureCode` and `FailureSource`; `ActionFailure`, `ActionFailureInit`, `FlowActionError` and `Mutation` take the code type as an optional last parameter.
- Audit entries say who made the call: `audit: { write, actor: ({ user }) => user.id }` reads the actor from what `ctx` resolved, and the entry has it as `actor`. A call that `ctx` refused has no actor; an `actor` that throws is logged and does not change the answer.
- Recipes for form libraries ([docs/recipes/form-libraries.md](docs/recipes/form-libraries.md)): react-hook-form and TanStack Form keep the field state and the schema checks, and the submission runs through a flow, with the optimistic item and the server's `actionFailure` as errors on the fields. Typed examples in `examples/integrations`, rendered with the real libraries by the tests.

## 1.0.0-rc.5

The sixth release candidate of 1.0, under the `next` dist-tag: `npm install mutaflow@next`. It adds a typed server context (`ctx`) and forms that work before JavaScript has loaded, two things next-safe-action and React's own Server Action forms had that mutaflow did not. Both are additive; one status code changes over HTTP (see Changed). All four packages are released at 1.0.0-rc.5; `@mutaflow/devtools` and `@mutaflow/testkit` require `mutaflow` `^1.0.0-rc.5`.

### Added

- A typed server context: `createMutationAction`, `withFlowContract` and `createMutationHandler` take `ctx`, which resolves what the checks need once per call, e.g. the user: `ctx: async () => ({ user: await currentUser() })`. Its value is passed, typed from what `ctx` returns, to `authorize`, `rateLimit.key`, `precondition.current` and the handler (after the call's context) and to `idempotency.scope` (after the input), so `auth()` is no longer called in each of them. An `ActionFailure` from `ctx` ends the call before anything else runs. For HTTP, `ctx` gets the `Request`. New type `ServerContextResolver`.
- Forms that work before JavaScript has loaded (progressive enhancement): `createFormAction(mutation, action)` in `mutaflow/next/server` makes the `<form action>` server action of a mutation, and `useFlowForm(flow, { formAction })` posts the form to it until the page is hydrated. The page comes back with field errors and the submitted text, or the result, in `formState`; after hydration, submissions run the flow as before. The form action reads the form with the mutation's schema and calls the given action, usually the one from `createMutationAction`, so validation, guards and invalidations are the same. New type `FormAction`; `useFlowForm` also takes `permalink`.

### Changed

- Over HTTP, a failure with code `"unauthorized"` is now a 401; it was a 400. The client takes it as an answer, as before.

## 1.0.0-rc.4

The fifth release candidate of 1.0, under the `next` dist-tag: `npm install mutaflow@next`. It adds run callbacks to the React hooks, the most common thing TanStack Query and next-safe-action had that mutaflow did not. The change is additive. All four packages are released at 1.0.0-rc.4; `@mutaflow/devtools` and `@mutaflow/testkit` require `mutaflow` `^1.0.0-rc.4`.

### Added

- Run callbacks on the hooks: `useFlow`, `useOptimisticFlow` and `useFlowForm` take `onSuccess`, `onError` and `onSettled` for every run, and `run(input, { onSuccess })` takes them for one run, e.g. to show a toast, navigate or call `router.refresh()`. The hook's are called first, then the run's; each is awaited before `run` resolves. A run that ends after a re-render calls the latest callbacks; none is called after unmount or `reset()`, and one that throws is logged without changing the result. New type `FlowRunCallbacks`.

## 1.0.0-rc.3

The fourth release candidate of 1.0, under the `next` dist-tag: `npm install mutaflow@next`. It fixes two server-side cases where a change that was made came back as an error, found by using `queue` with a `mutaflow/http` route handler in a Next.js app on 1.0.0-rc.2. The API is unchanged. All four packages are released at 1.0.0-rc.3; `@mutaflow/devtools` and `@mutaflow/testkit` require `mutaflow` `^1.0.0-rc.3`.

### Fixed

- A cache that failed after the handler ran (`revalidateTag` throwing, or `consistency` itself) turned a change that was made into an error: the client rolled it back, and with `idempotency` the mutation id was freed, so a retry made the change a second time. `createMutationAction`, `withFlowContract` and `mutaflow/http` now log the error and return the handler's result, as they already do when the idempotency store fails after the handler.
- `mutaflow/http` in a Next.js route handler with `cache: { revalidateTag, updateTag, revalidatePath }`: a mutation with `consistency.immediate` was saved, but the answer was a 500, because `updateTag` throws outside a Server Action. The client took it for a failure without an answer and rolled the change back. `createMutationHandler` now leaves `updateTag` out and revalidates the tags with `{ expire: 0 }`.

### Documentation

- In a Next.js app, prefer a Server Action to a route handler. With a route handler, refresh the page after a run (`router.refresh()`).

## 1.0.0-rc.2

The third release candidate of 1.0, under the `next` dist-tag: `npm install mutaflow@next`. It fixes what trying undo, conflicts, concurrency keys and `useMutationState` in an app on 1.0.0-rc.1 turned up. One type of the stable API changes: `FlowRunResult` is now a union on `status`, so a successful result has its `data`. All four packages are released at 1.0.0-rc.2; `@mutaflow/devtools` and `@mutaflow/testkit` require `mutaflow` `^1.0.0-rc.2`.

### Fixed

- `FlowRunResult` (what `run` returns): checking `result.status === "success"` did not narrow `result.data`, so TypeScript still saw `TResult | undefined` and apps wrote `result.data!`. It is now a union on `status`: a success has `data: TResult`. Code that reads a result without checking `status` compiles as before; code that builds a `FlowRunResult` with `status: "success"` must give it `data`. The fields that do not depend on `status` are exported as `FlowRunResultFields`.
- `useFlowForm` kept showing the last submission's `fieldErrors` and `formErrors` while the next submission ran, although they might no longer apply. While a submission runs, both are now empty. `formState` still has them.

## 1.0.0-rc.1

The second release candidate of 1.0, under the `next` dist-tag: `npm install mutaflow@next`. It fixes what building an app on 1.0.0-rc.0 turned up; the stable API is unchanged, apart from one new optional field, `OutboxEntry.runningUntil`. All four packages are released at 1.0.0-rc.1; `@mutaflow/devtools` and `@mutaflow/testkit` require `mutaflow` `^1.0.0-rc.1`.

Found by building an app on 1.0.0-rc.0 the way the documentation shows, with `create-next-app` and Next.js 16.

### Fixed

- `next build` failed on a page with `useMutationState` in a Next.js app with `cacheComponents` (new `create-next-app` projects turn it on): `getMutationState` read `Date.now()` while rendering, which Next.js refuses during a prerender. The clock is now read only when a run has an undo window. The devtools outbox panel did the same and now reads it only when entries are waiting. A test renders every hook and fails on a read of `Date.now()` or `Math.random()`, and `examples/next-app` builds with `cacheComponents`. Its note and payment pages read their data inside `<Suspense>`, as Next.js asks with it.
- `useOptimisticFlow` and `useFlowForm` with an `outbox`: a change queued offline disappeared from the screen while it waited in the outbox. It came back only once it was sent and the data revalidated. The hooks now show the outbox entries of their flow over `state`, after a reload too, as the outbox already does with `createResourceStore`.
- Outbox with two tabs open: a tab sent again an entry that another tab had just sent and was still waiting on, because a new entry counted as due at once. With `idempotency` the server ran it once, but the action was called twice. Without it, the mutation happened twice. A running entry now has `runningUntil` (new, optional, in `OutboxEntry`). Until then, other tabs leave the entry alone, even on a forced flush. After it, they take the page to be gone (30 s).

### Documentation

- How to show the optimistic updates of several flows on one list: chain the hooks through `.state`.
- The testkit README shows how to test the idempotency of a server action: pass `{ flowId, mutationId, attempt }` as its second argument. Its first example gives the flow a `name`, as the outbox and the `flow-name` ESLint rule require.

### Examples

- `examples/published-next-app` installs `mutaflow` and `@mutaflow/devtools` 1.0.0-rc.0 from npm. It stayed on 0.8.0: its lockfile kept that version. Checked against the registry: it type-checks and builds, and in the browser a submission succeeds and a server failure rolls back.

## 1.0.0-rc.0

The first release candidate of 1.0, published under the `next` dist-tag: `npm install mutaflow@next`. It removes the APIs that 0.8 deprecated, fixes the bugs below and sets upper bounds on the peer dependencies. 1.0.0 follows when it has been used in real apps and nothing in the stable API needs to change ([roadmap](docs/ROADMAP.md)).

All four packages are released at 1.0.0-rc.0; `@mutaflow/devtools` and `@mutaflow/testkit` require `mutaflow` `^1.0.0-rc.0`.

### Fixed

- A run queued behind another with the same `concurrency` key started as soon as the one before it had an answer, before that answer was part of the confirmed state. Its action could read the old state, such as an old version, and the server refused it as a conflict nobody made. The next run now starts once the result is confirmed.
- `MutaflowDevtools` left open before a reload broke hydration in a server-rendered app: it read the saved open state during the first render, so the browser rendered an open panel over the closed one from the server, and React threw the page's HTML away and rendered it again. The saved state is now read once mounted.
- Idempotency (`createMutationAction` and `withFlowContract` with `idempotency`): when the store failed after the handler had run (Redis restarting, say), the call threw although the change was made, so the client rolled it back and retried. And the id stayed claimed for `ttlMs`, 24 hours by default: a server that died mid-call, or a result that could not be stored, answered every retry with `"mutation_in_progress"` for a day. The caller now gets the handler's answer and the store error is logged; while the handler runs, the id is claimed for `pendingTtlMs` (new, default 5 minutes), after which a retry runs again. A store that fails to free the id after a failed call no longer replaces the handler's error with its own.
- `createRedisInvalidationTransport` did not tell the hub when the subscriber's connection had dropped, so browsers silently missed the invalidations published meanwhile (Redis pub/sub keeps nothing). `RedisSubscribe` gets a third argument, `onGap`, to call once the connection is back; the hub then sends browsers a `reset`. The examples call it, and catch the promises of `subscribe` and `unsubscribe`: one rejected while Redis was down, unhandled, stopped the Node process.
- The devtools timeline showed `duration: pending` for a finished run when its last two events had the same timestamp.
- `createSwrStore`: before `useSwrStore` connected it to an `SWRConfig` (on the first render), an optimistic update was applied twice and the confirmed value took the optimistic one, so a toggle showed the old state.
- `createTabSync`: a message on the channel with `type: "event"` and no event, from another script or another version, threw in the message handler. Messages without the fields of a run are now ignored.
- `createTabSync`: a tab that ended without its `pagehide` message reaching the others (it crashed, the browser discarded it, or closed it too fast, as WebKit does) left its runs in flight in the other tabs for good: "Saving in another tab…" never went away. Each tab now holds a Web Lock while it is open, and the others end its runs when the browser lets it go. `locks: false` turns it off.
- A subscriber that threw (a component, a devtools panel, the app's own `subscribe` callback) stopped the other subscribers of the event store, resource store, outbox, fault injector, id registry or SWR store from hearing the change, and an event-store subscriber that threw failed the run. The error is now logged as `[mutaflow] … listener failed` and the others are still called.

### Upgrading from 0.8

[docs/migration/from-0.8.md](docs/migration/from-0.8.md) lists what replaces each removed name, with examples. An app on 0.8 (or 0.7) that uses none of them needs no change: the published-packages example of 0.8.0 builds on 1.0.0-rc.0 as it is.

`createFlow` throws a `TypeError` when its config has `afterSuccess` or `afterError`, and names `onSuccess` or `onError`. TypeScript reports them only in an object literal written in the call; a config from JavaScript, or built apart, would have had its hook silently never called.

### Changed

- Peer dependencies have upper bounds: `react` `^19.0.0` (was `>=19.0.0`), `swr` `^2.3.0` (was `>=2.0.0`; 2.3.0 is the first SWR that supports React 19) and, for `@mutaflow/eslint-plugin`, `eslint` `^9.0.0 || ^10.0.0` (was `>=9`). CI runs the tests on the oldest of each, on Node 24 and 26, and type-checks with TypeScript 7.
- The packages ship their TypeScript sources next to `dist`. The source maps and declaration maps pointed to `src`, which was not published: bundlers warned about missing sources, and "go to definition" did not reach the code. A stack trace now leads to `node_modules/mutaflow/src/...`. `mutaflow` is 257 kB packed (was 190 kB); what an app bundles does not change.
- `@mutaflow/devtools` and `@mutaflow/testkit` describe what they do in `package.json` and have keywords.
- `createResourceStore` and `createQueryCacheStore` return `LayeredResourceStore`, a new type in which `getConfirmed`, `pendingLayers` and the layer methods are not optional. `store.getConfirmed("todos")` from the README did not compile in strict mode.
- The code examples of the documentation are type-checked against the built packages (`npm run check:examples`, part of `npm test` and of publishing). Examples that did not compile were fixed: a missing type argument to `queryTarget`, `context?.mutationId` in the payment recipe, JSX in a `ts` block, imports the SWR and React Router examples needed, and an ESLint plugin example that used one name for the action and its contract. `MVP_API.md`, the design of v0.1, is marked as historical.
- Property tests check the promises of the README over hundreds of random sequences of runs, answers, failures, cancels, refetches, lost connections and reloads: the view of the store, the screen during and after runs, `queue`, `drop` and `latest`, each outbox entry applied once, and temporary ids never reaching the server.
- The README says what cancelling a run whose request is already out does.
- The Quick Start works when copied into a new Next.js app: it imports what each file uses, gives `optimistic.insert` the types it cannot infer (without them `input` was `unknown` and the flow did not compile in strict mode), and shows the page that reads the posts under the tag the contract invalidates. Without that page, a new post disappeared on reload.
- The documentation site passes axe on every page (contrast of code, buttons and labels, the search button's name, sidebar groups that were buttons around links), fits a phone's width, has a favicon, and keeps the demo's place while it loads. CI checks its links to headings and images, and runs axe and a phone-width check on every page.
- What 1.0.0-rc.0 writes to storage and the wire (outbox entries in each storage, idempotency records and keys in Redis and Postgres, the Postgres tables, tab messages, HTTP requests and answers, realtime frames, poll pages and cursors, recordings) is kept in `tests/fixtures/wire/1.0.0-rc.0.json`, and every later version is tested to read it. Publishing needs the fixture of the version (`npm run wire:fixtures`). `docs/STABILITY.md` lists the formats it left out.
- Browser tests (`npm run test:browser`) run the outbox, tab sync, `tabs: true` and shared polling in Chromium, Firefox and WebKit with their own IndexedDB, BroadcastChannel, Web Locks and offline mode.
- Every hook of `mutaflow/react` and the devtools are tested rendering on the server with no DOM, hydrating that HTML with no mismatch, and in `<StrictMode>`: one action call and one set of events per run, no run aborted by the second mount, and no subscription left after unmounting.
- Mutation testing of the core with Stryker (`npm run test:mutation`), weekly in CI.
- Fault tests run server actions on Redis through a proxy that cuts or slows every connection: Redis down before or during a call, a server that dies mid-call, the same request delivered many times to two instances over a slow network, the rate limiter with Redis down, and a dropped pub/sub connection, with ioredis and node-redis. CI runs them against Redis 6.2, Redis 8 and Valkey; without `REDIS_URL`, against a small Redis in the test process.
- Leak tests: 10 000 runs (succeeding, failing with retries, cancelled), 1 000 mounts and unmounts of every hook and the devtools, 2 000 mutations through the outbox, 500 tabs and 5 000 invalidation streams leave the heap where it was, give or take 1 MB, and no subscription, timer or channel behind.
- Benchmarks (`npm run bench`, in CI): the cost of a run, of subscribers, of the event log, the outbox, an idempotent server action and a realtime message, measured against a fixed piece of JavaScript so the budgets hold on any machine, and checks that costs grow no faster than they should.
- `npm run check:edge` (in CI) runs the server entry points (`mutaflow/next/server`, `http`, `realtime`, `redis`, `saga`) in Cloudflare's workerd and Vercel's Edge Runtime: a Server Action and an HTTP handler with idempotency and retries, a saga that compensates, the Redis store over a raw-command client, polling, and a stream that gets what another request publishes.
- `scripts/check-packages.mjs`, run by each package's `prepublishOnly`, no longer inherits the options of `npm publish` (`--dry-run`, `--tag`): a manual dry run failed, and a manual publish with `--tag next` would have installed the peers at their `next` tag. The `mutaflow-contracts` bin of `@mutaflow/testkit` is written as npm normalizes it (`dist/cli.js`), so publishing no longer warns that it "was invalid and removed".
- `npm run check:bundlers` (in CI) builds an app that uses every browser entry point with Vite 8 and webpack 5 in production mode, and runs it in Chromium. It checks that the bundle holds no server code and that both bundlers leave out what the bundle-size scenarios do not import.
- Publishing runs `scripts/check-release.mjs` first, from the release script and from each package's `prepublishOnly`: the public API matches `api/`, every name the docs import from `mutaflow` is exported, and the tarballs hold only `dist`, `src` and the docs, have consistent metadata, source maps that resolve, and entry points that import in Node and type-check strictly in an empty project. CI runs the same checks, plus Prettier and ESLint, on every pull request.

### Removed

Each was deprecated in 0.8, and its `@deprecated` note named the replacement; [the upgrade guide](docs/migration/from-0.8.md) lists them all.

- `afterSuccess` and `afterError`: use `onSuccess` and `onError`, which get the same context.
- From `mutaflow/next`: `createNextSafeActionAdapter`, `NextSafeActionError` and `isNextSafeActionError`. From `mutaflow`: the `NextSafeAction*` types. From `mutaflow/next-safe-action`: the `nextSafeAction` alias. Everything for next-safe-action is in `mutaflow/next-safe-action`.
- `createNextServerHelpers` from `mutaflow/next/server`.
- `UseFormFlowOptions`: use `UseFlowFormOptions`.
- From `mutaflow`: `resolveFlowAction`, `isFlowActionAdapter`, `getInstalledFaultInjector`, `unwrapActionResult`, `deepEqual` and `defaultIdRegistry`.
- From the `IdRegistry` type: `begin`, `settle`, `fail`, `queue`, `references`, `rewrite` and `rewriteKnown`, which runs and the outbox call. A registry is made with `createIdRegistry()`; `create`, `resolve`, `status` and `subscribe` stay.
- From `FlowRunOptions`: `applyOptimistic` and `undoDelayMs`, which only `useOptimisticFlow`, the outbox and `@mutaflow/testkit` pass.

## 0.8.0

The last minor release before 1.0, and the public API as 1.0 will freeze it: `defineMutation` is stable, every change from the [API review](docs/API-REVIEW-1.0.md) is in, and what 1.0 removes is deprecated.

All four packages are released at 0.8.0. `@mutaflow/eslint-plugin` changes only in requiring Node.js 24.

### Upgrading from 0.7

- Update `mutaflow`, `@mutaflow/devtools` and `@mutaflow/testkit` together: devtools and testkit 0.8.0 require `mutaflow` ^0.8.0.
- `optimistic.insert`, `update`, `remove` and `replace` no longer take the unused third type argument `TResult`. Only a call that passed all three type arguments by hand needs a change: pass the first two.
- The server side needs Node.js 24 or later (below).

### Changed

- **`defineMutation` is stable**, and with it `Mutation`, `createMutationAction` and `createMutationHandler`. It was experimental since 0.3 and has not changed in a breaking way since 0.4. Nothing changes in the code.
- **Node.js 24 or later.** The packages declare `engines.node` `>=24`, and CI tests Node 24 only (it tested 20, 22 and 24). Node 24 is the active LTS line; Node 20 reached its end of life in April 2026, and Node 22 gets only maintenance fixes until April 2027. This affects only the server side (Next.js, the HTTP handler, the Redis and Postgres stores); in the browser and in React Native nothing changes.
- **`onSuccess` and `onError` get the run's full context**, the one `afterSuccess` and `afterError` get: besides the input and the result or error, `flowId`, `attempt`, `meta`, `signal`, and `invalidations`, `consistency` and `redirectTo` on success, `cancelled` on error. The old fields are still there, so existing callbacks keep working.
- **`createMutationHandler` passes the call context to its handler**, as `createMutationAction` does: `handler(input, { mutationId, traceparent })`, from the request headers. New type `MutationHandlerContext` in `mutaflow/http`.
- **`UseFlowFormOptions.parse` is optional**: it may be left out for a flow that has its own parser (`defineMutation`), which the `useFlowForm` overloads check.
- `mutaflow/next-safe-action` exports the `NextSafeAction*` types and `NextSafeActionFlowConfig`, so everything for next-safe-action comes from one place.
- `useFlowState` and `useMutationState` say in their docs when to use which.

### Deprecated

Each still works in 0.8 and is removed in 1.0; its `@deprecated` note names the replacement.

- `afterSuccess` and `afterError`: use `onSuccess` and `onError`.
- The next-safe-action re-exports from `mutaflow/next` (`createNextSafeActionAdapter`, `NextSafeActionError`, `isNextSafeActionError`) and the `NextSafeAction*` types from `mutaflow`: import them from `mutaflow/next-safe-action`. The `nextSafeAction` alias: use `createNextSafeActionAdapter`.
- `createNextServerHelpers`: pass the bindings to `createMutationAction`, `withFlowContract`, `applyFlowContract` and `applyNextServerConsistency`.
- `UseFormFlowOptions`: use `UseFlowFormOptions`.
- Internals exported from `mutaflow`: `resolveFlowAction`, `isFlowActionAdapter`, `getInstalledFaultInjector`, `unwrapActionResult`, `deepEqual`, `defaultIdRegistry`, and `IdRegistry`'s methods other than `create`, `resolve`, `status` and `subscribe`.
- The `runFlow` options `applyOptimistic` and `undoDelayMs`, which only mutaflow's own modules pass.

## 0.7.0

Mutations beyond the browser tab and the long-running server: queued changes that stay on screen, optimistic layers over TanStack Query and SWR caches, Postgres stores, realtime on serverless hosts, React Native, and a floating devtools overlay. Plus the groundwork for 1.0: stability tiers, deprecations and a frozen wire protocol. `mutaflow`, `@mutaflow/devtools` and `@mutaflow/testkit` are released at 0.7.0; `@mutaflow/eslint-plugin` is unchanged and stays at 0.6.0.

### Upgrading from 0.6

- Update `mutaflow`, `@mutaflow/devtools` and `@mutaflow/testkit` together: devtools and testkit 0.7.0 require `mutaflow` ^0.7.0.
- `outbox.start()` flushes on the browser's `online` event without waiting for entries' backoff (as `flush({ force: true })`): the network is back, so they are sent at once.
- An outbox created with `store` now keeps queued updates on screen. A run queued with it ends with `rolledBack: false`. Pass `keepOptimistic: false` to roll queued runs back as in 0.6.
- Where `crypto.getRandomValues` is missing (React Native without `react-native-get-random-values`), mutation ids still fall back to `Math.random`, and mutaflow now warns once.

### Added

- **Queued changes stay on screen**: with `store`, `createMutationOutbox` keeps the optimistic update of a queued run until it sends it, instead of rolling it back, and shows the updates of its entries again after a reload. The update is removed when the server answers with a failure, or the entry is discarded, dropped or sent by another tab. `keepOptimistic: false` keeps the old behavior. `FlowRunJournal` has a new optional method, `keepsOptimistic(store)`.
- `store.addLayer` with the id of a layer that exists replaces it in place, keeping the order of the runs.
- **`mutaflow/query`**: `createQueryCacheStore(queryClient)` is a resource store over the TanStack Query cache, so optimistic updates are layers over cached queries that survive refetches; `queryTarget(queryKey)` and `queryKeyOf(target)` map query keys and resource keys; `invalidateQueriesOnSuccess(events, queryClient)` invalidates the queries of each successful run's invalidations.
- **`mutaflow/swr`**: `createSwrStore()` with `store.provider` for `SWRConfig` and `useSwrStore(store)`, the same layers over the SWR cache; `revalidateOnSuccess(events, mutate)`. `swr` 2 is an optional peer dependency.
- **`mutaflow/postgres`**: `createPostgresIdempotencyStore`, `createPostgresSagaStore` and `createPostgresRateLimiter` keep idempotency results, saga progress and rate limits in Postgres tables, with any client that has `query(text, values)` (`pg`, PGlite, Neon) or a postgres.js function. `postgresSchema`, `ensurePostgresSchema` and `prunePostgresStores` create and clean the tables. `npm run test:postgres` runs the tests on PGlite, and CI against Postgres 13 and 17.
- **Bundle budgets**: `npm run size` bundles what apps import (`createFlow` and `runFlow`, `useFlow`, the outbox, devtools, and more), checks each against its gzip budget in `scripts/bundle-budget.json`, and fails when an import pulls in a module it does not use. CI runs it. The README lists the sizes.
- **Stability policy** ([docs/STABILITY.md](docs/STABILITY.md)): which APIs are stable and which experimental (`api/stability.json` and `@experimental` tags, printed in `api/*.api.md`), how deprecations work (`@deprecated since x.y: use ...`, checked by `npm run api:check`), and the wire formats frozen as `PROTOCOL_VERSION` 1, pinned by `tests/wire-formats.test.mjs`.
- **`<MutaflowDevtools />`** (`@mutaflow/devtools`): a floating corner button that counts running and failed runs and opens the timeline, fault injection, time travel and outbox in tabs, keeping its state across reloads. `OutboxPanel` lists waiting mutations with "Send now" and "Discard".
- **Realtime without a long-running server**: `subscribeToInvalidations({ source })` takes `pollingSource`, `webSocketSource`, `pusherSource` or `ablySource` besides SSE, and applies a message that arrives twice only once. `createInvalidationHub({ log })` writes to a log for `hub.pollResponse`; `createMemoryInvalidationLog` and `createPostgresInvalidationLog` (a `mutaflow_invalidations` table, pruned after an hour) provide one. `hub.webSocket(socket)` serves WebSockets. `createPostgresInvalidationTransport` carries messages between instances with LISTEN/NOTIFY.
- **Recipes and migration guides** ([docs/recipes](docs/recipes), [docs/migration](docs/migration), and on the site): file upload with progress and cancel, optimistic changes to an infinite list, autosave, and payments; migrating from TanStack Query `useMutation` and from next-safe-action. Each has a type-checked example in `examples/integrations` and runs in `tests/recipes.test.mjs`.
- **`mutaflow/react-native`**: `createAsyncStorageOutboxStorage` and `createMmkvOutboxStorage` keep outbox entries on the device; `netInfoTrigger` and `appStateTrigger` flush when the network comes back or the app returns to the foreground. `outbox.start({ triggers })` takes them. Tested without `navigator.locks`, `BroadcastChannel`, IndexedDB and `online` events, as on Hermes.
- `examples/integrations`: type-checked examples of the integrations (`npm run typecheck:examples`).
- **Postgres LISTEN reconnects**: pass `listen` a function that opens a connection, and `createPostgresInvalidationTransport` opens a new one when it drops (waiting from `reconnectMs` up to 30 s), then tells subscribers to refresh: the hub sends `reset` over SSE and WebSockets. Messages over the 8000-byte NOTIFY limit are sent in parts (`splitForNotify`).
- **Polling and WebSockets back off**: failed polls and reconnects wait longer each time, with jitter (`maxIntervalMs`, `maxReconnectMs`). One tab of a browser polls for all of them over Web Locks and `BroadcastChannel` (`tabs: false` to poll in each tab).
- **Devtools overlay from the keyboard**: the focus moves to the panel and back to the button, arrow keys, Home and End switch tabs, and Escape closes it when the focus is in it. The button counts failures since the panel was last open. The live demo shows it.
- **React Native, checked against the real packages**: `examples/react-native` type-checks against AsyncStorage 3, NetInfo 12 and MMKV 4 and runs the outbox on their test mocks in CI. AsyncStorage 3 (`getMany`) is supported, and the AsyncStorage outbox keeps an index of its entries instead of listing every key of the app.

### Fixed

- `createPostgresInvalidationLog` reads by transaction: a message from a transaction that commits after a later one is no longer skipped. The table has a `txid` column; cursors are `txid.seq.time`.
- `createMemoryInvalidationLog` lost the first message published into an empty log when polled: its cursor was `""`, which the hub took as no cursor.
- Coalesced runs that are queued in the outbox keep the merged change on screen, as the outbox will send it; before, only the first run's change stayed.

## 0.6.0

Mutations that survive what users do: go offline, open a second tab, edit a record someone else changed. Plus a test for the cache contract, replays of recorded races, and mutations over HTTP for React Router 7 and TanStack Start. `mutaflow`, `@mutaflow/devtools` and `@mutaflow/testkit` are released at 0.6.0, together with a new package, `@mutaflow/eslint-plugin` 0.6.0.

### Upgrading from 0.5

- Update the packages together: `@mutaflow/devtools` and `@mutaflow/testkit` 0.6.0 require `mutaflow` ^0.6.0, and use exports that are new in it.
- `MutationEventType` has a new member, `"flow:queued"`. A `switch` over event types that TypeScript checks for exhaustiveness needs a case for it.
- `createResourceStore` keeps optimistic updates as layers. `store.set` while a run is in flight keeps that run's update on top instead of erasing it, and `store.update(target, fn)` now gives `fn` the confirmed value, without the optimistic updates of runs in flight. A run skipped or failed while a newer run changed the same resource now reports `rolledBack: true`: its own update is taken away and the newer one stays. Flows with a custom `optimistic.rollback` behave as before.
- `MutationEvent` has two new optional fields, `mutationId` and `origin`; events are otherwise unchanged. Nothing is removed or renamed.

### Added

- **Coalescing**: `coalesce: { merge, key?, delayMs?, maxWaitMs? }` on a flow merges runs started in quick succession into one call; the merged runs end with its outcome.
- **Batching**: `createActionBatcher(batchAction)` in `mutaflow/next` sends calls of several mutations made at about the same time in one server action call; `createBatchAction(actions)` in `mutaflow/next/server` runs them, each through its own action.
- **Server guards** on `createMutationAction`, `withFlowContract` and `createMutationHandler`: `authorize` (code `"forbidden"`, HTTP 403), `rateLimit` with `createMemoryRateLimiter` or `createRedisRateLimiter` (code `"rate_limited"` with `retryAfterMs`, HTTP 429 with `Retry-After`), and `audit`, one entry per call with its outcome. `ActionFailure` and `FlowActionError` carry `retryAfterMs`.
- **`mutaflow/saga`**: `defineSaga` and `createSagaRunner` run mutations of several steps; when a step fails, the steps done are compensated in reverse. Progress is kept per mutation id (`createMemorySagaStore`, `createRedisSagaStore` in `mutaflow/redis`), so a retry goes on from the step it stopped at. `runner.status(mutationId)` reports each step.
- **`mutaflow/realtime`**: `createInvalidationHub` and the `broadcast` option on server actions send the invalidations of successful mutations to other browsers over Server-Sent Events (`hub.sseResponse(request)`, with `Last-Event-ID` replay and a per-client `filter`); `subscribeToInvalidations` in the browser skips its own mutations by mutation id. `createRedisInvalidationTransport` in `mutaflow/redis` carries them between server instances.
- `createMutationAction` and `withFlowContract` pass the call's context (`mutationId`, `traceparent`) to the handler as its second argument.
- **Optimistic layers** in `createResourceStore`: each run's optimistic update is a layer over the confirmed value. `set` with fresh data keeps the layers of runs in flight on top, a failed run removes only its own layer, and a successful one folds it into the confirmed value. New store methods `getConfirmed`, `pendingLayers`, `addLayer`, `removeLayer`, `commitLayer`.
- **Temporary ids**: `createTempId()`, `tempId: { from, to }` on a flow, and `useResolvedId` / `resolveTempId`. A run whose input holds the temporary id of an item still being created waits for the real id and is sent with it; when the create fails, it fails with `DependencyError`. The outbox sends queued creates first and writes real ids into the queued entries.
- **`mutaflow/outbox`**: `createMutationOutbox({ storage, flows })` keeps runs until the server answers. A run that fails without an answer ends with `queued: true` and is sent again later, after a reload too, with the same mutation id; one tab sends at a time, and `flush({ force: true })` skips the wait between attempts for a "Retry now" button. Storages for IndexedDB, localStorage and memory. `runFlow` and `useFlow` take `outbox`; `useOutbox(outbox)` in `mutaflow/react` shows what is not saved yet. New event `flow:queued`.
- **`mutaflow/tabs`**: `createTabSync({ events })` shares mutation events between the tabs of a site over `BroadcastChannel`; runs of other tabs carry `origin`. `concurrency: { mode, key, tabs: true }` applies the mode across tabs with Web Locks.
- **Conflicts**: `conflictFailure(...)` and `getConflict(error)`; `version` on `defineMutation` with `mutation.rebase(input, conflict)`; `precondition` on `createMutationAction` and `withFlowContract`, and `checkPrecondition`. A stale edit is answered with code `"conflict"` and the record as it is now, after idempotency and before the handler.
- **Three-way merge**: `mutation.merge(input, conflict, base)` merges an edit with the record saved meanwhile, field by field; only fields both sides changed are conflicts. `mergeChanges`, `mergeText` and `mergeStrategies` (`union`, `text`, `max`, `mine`, `theirs`) work without a mutation.
- **Cache coverage**: `cacheTags(...)` in `mutaflow/next`; `checkContractCoverage` and `expectContractCoverage` in `@mutaflow/testkit` find reads no mutation refreshes, invalidations no read uses, and mutations that invalidate nothing.
- **Documentation site** at https://javaquasar.github.io/mutaflow/: a guide (introduction, getting started, how a run works, production checklist), a page per feature generated from the README, the package READMEs and the API reference; built with VitePress from `website/` and published by `.github/workflows/docs.yml`.
- **`@mutaflow/eslint-plugin`** (new package): `server-action-contract`, `idempotent-writes`, `no-string-tags` and `flow-name`, with a `recommended` flat config.
- **`mutaflow-contracts`** CLI in `@mutaflow/testkit`: prints the read × mutation matrix from `mutaflow.contracts.mjs` (text, `--markdown`, `--json`) and exits with 1 on gaps; `runContractCli` and `formatCoverageMatrix` in `@mutaflow/testkit/contracts`.
- **Fault injection**: `createFaultInjector()` and `installFaultInjector()` in `mutaflow` add latency, offline, server errors, lost answers and conflicts to the actions of a flow, by flow name, with `probability` and `times`; `runFlow` and `useFlow` take `faults`. `FaultInjectionPanel` in `@mutaflow/devtools` sets them while the app runs, and `MutationDevtoolsPanel` takes `faults`.
- **Time travel**: `MutationTimeTravelPanel` and `timeTravelFrames` in `@mutaflow/devtools` step through the runs of the page or of a loaded recording, showing where every run stood at each event; `MutationDevtoolsPanel` takes `timeTravel`.
- **Race fuzzing**: `fuzzRaces` and `expectNoRaces` in `@mutaflow/testkit` run mutations in many seeded random orders of answers, network errors, lost responses and cancels against a fake server and check an invariant; a failing case is shrunk and comes with its seed, steps and a recording for `replayRecording`.
- **Record and replay**: `createRecording(events)` and `parseRecording(json)` in `mutaflow`, an **Export recording** button in devtools, and `replayRecording` / `expectReplayToMatch` in `@mutaflow/testkit`.
- **`mutaflow/http`**: `createMutationHandler(mutation, handler, options)` answers a Web `Request` (React Router 7 actions, TanStack Start server routes) with validation, precondition, idempotency and tracing; `createHttpAction(url)` is the client half.
- `getFlowName(flow)` and `reviveMutationError(error)` in `mutaflow`. Every event carries the run's `mutationId`.

### Examples and tooling

- `examples/next-app` has a note editor, `/notes/[noteId]`: an edit made offline is kept across a reload and saved once, a save in one tab shows in the others, and an edit of an old version asks what to keep. End-to-end tests cover each case.
- `npm test` runs the tests of the new modules, including a real HTTP server for `mutaflow/http` and IndexedDB (`fake-indexeddb`) for the outbox.
- `npm run test:redis` runs integration tests of the Redis stores and the realtime transport across two server instances, one on ioredis and one on node-redis; CI runs them against Redis 6.2, Redis 8 and Valkey 8.
- **Live demo** at https://javaquasar.github.io/mutaflow/demo: a todo list in the browser against a pretend server, with faults to switch on, the outbox, conflicts, undo and the devtools panels. Playwright tests it before the site is published.

## 0.5.0

Idempotent retries for apps with more than one server instance: an idempotency store in Redis, and checks for stores of your own. All three packages are released at 0.5.0.

### Upgrading from 0.4

- Update the packages together: `@mutaflow/devtools` and `@mutaflow/testkit` 0.5.0 require `mutaflow` ^0.5.0.
- Nothing else changes: 0.5.0 only adds exports; none is removed, renamed or changed. To keep mutation ids in Redis, replace `createMemoryIdempotencyStore()` with `createRedisIdempotencyStore(client)` from `mutaflow/redis`.

### Added

- **`mutaflow/redis`**: `createRedisIdempotencyStore(client, { prefix?, serializer? })`, an `IdempotencyStore` in Redis for apps with several server instances. It takes an ioredis or node-redis client, or a function that sends a raw command; mutaflow has no Redis dependency. `claim` is an atomic `SET NX PX`.
- **`idempotencyStoreConformance(createStore)`** in `@mutaflow/testkit`: the checks every `IdempotencyStore` must pass (atomic claim, round-trip, release, TTL), for stores of your own.

### Examples and tooling

- `examples/next-app` has a payment page, `/pay/[orderId]`: `drop` for double clicks, idempotency for a lost response or a retry that arrives while the first call runs, and an order check for a second tab. End-to-end tests count the card charges in each case. With `REDIS_URL` set, the example keeps mutation ids in Redis; CI runs its end-to-end tests that way.
- The Redis store and the memory store run the conformance checks in CI, against Redis 6.2 and 8 and Valkey 8, through ioredis and node-redis.
- `api/` holds a report of the public API of each package, generated from the built type declarations. CI fails when the API differs from it, so every API change shows up in review: run `npm run api:update` and commit the result. CI also checks that each entry point resolves with `@arethetypeswrong/cli`.
- Pull requests run dependency review again: a pull request that adds a dependency with a moderate or higher advisory fails. Dependabot alerts and private vulnerability reporting are enabled for the repository.
- `examples/published-next-app` installs `mutaflow` and `@mutaflow/devtools` 0.4 from npm.

## 0.4.0

Control over what reaches the server: concurrency per key, an undo window, and retries that do not repeat a mutation. Mutation state anywhere in the tree with `useMutationState`, one trace from the click to the server handler, and security checks before every release. All three packages are released at 0.4.0.

### Upgrading from 0.3

- Update the packages together: `@mutaflow/devtools` and `@mutaflow/testkit` 0.4.0 require `mutaflow` ^0.4.0.
- A server action passed to `defineMutation(...).client()` now receives a second argument, `{ flowId, mutationId, traceparent?, attempt }`. Actions built with `createMutationAction` use it; an action of your own that takes a second parameter of its own should move it into the input.
- `MutationEventType` has a new member, `"flow:undo-window"`. A `switch` over event types that TypeScript checks for exhaustiveness needs a case for it.
- Nothing is removed or renamed.

### Added

- **`concurrency` on flows**: `"parallel"` (default), `"queue"`, `"drop"` or `"latest"`, optionally per key (`{ mode, key: (input) => input.id }`). `"latest"` keeps only the newest waiting run (quick toggles, autosave), `"drop"` ignores double submits, and `"queue"` runs the actions of one key in order (for actions that are not Server Actions: Next.js already sends those one at a time, but sends every one of them). The optimistic update is shown at once and only the server call waits; no mode aborts a call in flight. Skipped runs end as `cancelled` with a `MutationSkippedError` (`reason: "busy" | "superseded"`, `isMutationSkippedError`) and roll back their optimistic update. `defineMutation(...).client()` takes it too.
- **One trace from the browser to the server.** `createOpenTelemetrySink` exposes `traceparent(flowId)` for a run in flight, the event store asks its sinks for it (`MutationEventStore.traceparent`), and the flow passes it to the action as `FlowActionContext.traceparent`. `defineMutation(...).client()` forwards it. On the server, `withFlowContract` and `createMutationAction` with a `tracer` link their span to the client span, or, with `continueTrace: { trace, context }` from `@opentelemetry/api`, make it a child of the client span. `parseTraceparent` and `formatTraceparent` are exported from `mutaflow/otel`; `OtelTracerLike.startSpan` takes an optional parent context and `links`.
- **Undo window.** `undo: { delayMs }` on a flow holds the action after the optimistic update is shown. Cancelling the run within the window (`cancel(flowId)` or its `signal`) rolls the update back and the action is never called; the run ends as `cancelled` with `attempts: 0`. The run emits a new event, `flow:undo-window`, with `undoUntil`. `useMutationState` reports `undoUntil` and `undoable` per run and re-renders when a window ends.
- **Idempotent retries.** Every run gets a random `mutationId`, the same for all its attempts (`FlowActionContext.mutationId`, `runFlow(..., { mutationId })`). `defineMutation(...).client()` forwards `{ flowId, mutationId, attempt }` to the server action. `createMutationAction` and `withFlowContract` take `idempotency: { store, ttlMs?, scope?, waitMs? }`: the handler runs once per id, a retry gets the stored result (and the contract is applied again), a retry that arrives while the first call runs waits for it, and an id reused with another input is answered with `actionFailure` code `"idempotency_key_reused"`. `createMemoryIdempotencyStore()` and the `IdempotencyStore` interface are in `mutaflow/next/server`.
- **`useMutationState(flow, { events, key | match })`** in `mutaflow/react` reads the runs of a flow from the event store, in any component: `pending`, `pendingRuns` (input, `flowId`, `startedAt`) and `latest`, the run that ended last with its status and result or error. Runs skipped by `concurrency` are left out of `latest`. `key` uses the flow's concurrency key. `getMutationState(events, flow, filter)` in `mutaflow` is the same summary without React.

### Examples and tooling

- **Security checks gate every release.** A new `Security` workflow runs security tests (`npm run test:security`: prototype pollution through form fields, server-side input validation, idempotency key isolation, trace context validation, no user data in telemetry, the contents of the published packages), a dependency scan (`npm audit` at moderate and above, `npm audit signatures`) and CodeQL with the `security-extended` queries. It runs on pull requests, on `main`, weekly, and before publishing: `release.yml` publishes only after it passes. `SECURITY.md` explains how to report a vulnerability.

- `examples/next-app` has a "done" checkbox per todo, toggled through a flow with `concurrency: "latest"` per todo. Its end-to-end test clicks four times and checks that two calls reach the server and the last click wins.
- `examples/next-app` deletes todos with a 3-second undo window and a "Deleted. Undo" toast built on `useMutationState`. End-to-end tests check that an undone delete sends nothing and that a delete that is not undone reaches the server.
- The create action of `examples/next-app` uses `idempotency`. An end-to-end test drops the response of the first call: the form's retry gets the stored todo, and there is one todo and no "already exists" error.
- Each todo shows "Saving…" while its toggle is in flight, and the list shows how many todos are being saved, both read with `useMutationState` in components that do not run the toggle.

### Fixed

- **Form fields named like `Object.prototype` members.** `formDataToObject` (and so `formParser`, `useFlowForm` and `defineMutation(...).parse`) turned a field named `constructor` or `toString` into an array with the inherited function, and a field named `__proto__` replaced the prototype of the result. Field names are now always plain own properties.

- **Type checks of flows stay strict next to `defineMutation`.** After `runFlow` (or another function that infers its types from a flow) was called with a `defineMutation(...).client()` flow, TypeScript could stop reporting a mismatched result or optimistic state type for any `FlowDefinition` in the program. `FlowDefinition` now declares the variance of its type parameters.
- Rolling back a run that has no `rollback` no longer restores its snapshot over the optimistic update of a newer run of the same resource.

## 0.3.0

One definition per mutation for the server action and the client flow, a helper to use flow contracts with next-safe-action, and server-side tracing. All three packages are released at 0.3.0. Nothing is removed or renamed, so code written for 0.2 keeps working.

### Upgrading from 0.2

- Update the packages together: `@mutaflow/devtools` and `@mutaflow/testkit` 0.3.0 require `mutaflow` ^0.3.0. In 0.x a caret range does not cross minor versions, so devtools and testkit 0.2 do not accept `mutaflow` 0.3.

### Added

- **`defineMutation` (experimental)** in `mutaflow/next` declares a mutation once, in a module shared by the server action and the client flow: its name, an input schema (any Standard Schema) and the `invalidate` / `consistency` contract.
  - `createMutationAction(mutation, handler, bindings)` in `mutaflow/next/server` validates the input with the schema again on the server, returns issues as an `ActionFailure` (code `"invalid_input"`) with field errors without running the handler, and applies the contract after the handler succeeds.
  - `mutation.client(serverAction, options)` builds the flow with the mutation's name and contract. `optimistic` and the other flow options go here, and the state type is inferred from them.
  - The flow carries the schema's `parse`, so `useFlowForm(flow, { state })` needs no `parse` option.
- **`applyFlowContract(contract, input, result, bindings)`** in `mutaflow/next/server` applies a flow contract for a mutation that succeeded and returns what was applied. Use it when something else builds the server action, such as next-safe-action. `withFlowContract` and `createMutationAction` use it, and `createNextServerHelpers` binds it as `applyContract`.
- **Server action spans.** `withFlowContract` and `createMutationAction` take a `tracer` option and record each call as a span `mutaflow server <name>`: the outcome, the failure code and fields, and the tags and paths sent to `updateTag`, `revalidateTag` and `revalidatePath`. The span is active while the handler runs, so its own spans become children. A `name` option sets the span name. `OtelTracerLike` gains an optional `startActiveSpan`.
- **`@mutaflow/testkit`: `createNextCacheRecorder()` and `expectNextCache()`** test what a server action invalidated without Next.js. `{ updateTag: false }` acts like Next.js 15.
- **`FormFlowDefinition`**: a flow with its own `parse`. `useFlowForm` uses it when the options do not pass one; a plain flow still requires `parse`.

### Examples and tooling

- Releases are published by GitHub Actions through npm Trusted Publishing, with provenance. Publishing a GitHub release runs the checks and publishes the packages whose version is not on npm yet; see `RELEASING.md`.
- `examples/published-next-app` runs on Next.js 16 with `mutaflow` 0.2.1 from npm and passes `updateTag`. `npm audit` reports no vulnerabilities there.
- `examples/published-next-app` keeps the chosen scenario after a submission. React resets a form after its action, which put the scenario select back to "Fast success" while the page still described the chosen scenario. The select now sits outside the form, and a hidden input sends the scenario.
- `examples/next-app` uses `defineMutation` with a zod schema.
- The READMEs compare Mutaflow with `next-safe-action` in a feature table, with an example of using both.

## 0.2.1

Supports Next.js 16 in `mutaflow/next/server`. Only `mutaflow` is released: `@mutaflow/devtools` and `@mutaflow/testkit` stay at 0.2.0 and work with it.

### Fixed

- **`mutaflow/next/server` works with Next.js 16.** Next.js 16 requires the second argument of `revalidateTag` (a `cacheLife` profile) and deprecates calls without it.
  - `NextCacheBindings.revalidateTag` now accepts Next.js 16's `revalidateTag` without a type error; Next.js 15's still fits.
  - A profile is always passed: `"max"` for stale-while-revalidate, `{ expire: 0 }` (expire now, as before) otherwise. Next.js 15 ignores it.
  - `revalidateProfile` in the options of `withFlowContract` and `applyNextInvalidations` overrides it. The `NextRevalidateTagProfile` type is exported.

### Examples and tooling

- `examples/next-app` runs on Next.js 16 and passes `updateTag`, so `consistency.immediate` uses it. `npm audit` reports no vulnerabilities there.
- `examples/published-next-app` installs 0.2.0 from npm and stays on Next.js 15 until 0.2.1 is published. CI now builds it from npm, without the workspace.
- `examples/published-next-app` sets `outputFileTracingRoot` with `path.join(import.meta.dirname, ...)`. The previous `new URL(...).pathname` produced `/C:/...` on Windows, which Turbopack in Next.js 16 rejects.
- Each package's `build` (and so `prepublishOnly`) removes `dist` first, so files from an older build cannot end up in a published package.
- `npm audit` fixes for the repository's dev dependencies and for both examples.

## 0.2.0

Mutaflow now covers the whole path of a mutation in a Next.js App Router app:

- **Forms.** A `<form action>` with typed field errors from the client and the server.
- **Server Actions.** Expected failures still reach the client in production builds.
- **Optimistic UI.** Built on React `useOptimistic` over Server Component data.
- **Cache invalidation.** Declared once, in a contract shared by server and client.
- **Monitoring.** The mutation log goes to OpenTelemetry and Sentry.

The release also fixes several runtime bugs in `runFlow` and `useFlow`.

### Upgrading from 0.1

These changes can affect existing code:

- **`createServerActionAdapter` no longer passes a second argument.** It used to forward `{ flowId, attempt, signal }` to every Server Action. Use `createServerActionAdapter(action, { forwardContext: true })` if the action reads `flowId` or `attempt`. The `AbortSignal` is no longer passed, because it cannot be used on the server.
- **`runFlow` resolves instead of rejecting** when `beforeRun` or `optimistic.apply` throws. Check `result.status` instead of catching the error.
- **A failure after the action succeeded is no longer retried or rolled back.** This covers `invalidate`, `consistency`, `redirect`, `reconcile`, `onSuccess` and `afterSuccess`. The run settles with `status: "error"` and keeps `data`, because the server-side mutation already happened.
- **The `flow:error` event stage is `"rolled_back"` only when optimistic state was actually rolled back.** It used to be `"rolled_back"` whenever the flow had an `optimistic` config.
- **`useFlow` aborts in-flight runs on unmount and on `reset()`**, which rolls back their optimistic state. `cancel()` without arguments targets the latest run.
- **`createMutationEventStore()` keeps the latest 1000 events.** It used to keep every event for the life of the page. Pass `limit` to change this.
- **Types:**
  - `resolveFlowAction` and `FlowConfig.action` allow an action to resolve to an `ActionFailure`.
  - The `optimistic.*` helpers return `OptimisticPatch`, an optimistic config without `onSuccess`.
  - Callbacks in `optimistic` and `reconcile` configs without a typed target receive `current: any` instead of `unknown`.
- **Testkit.** `@mutaflow/testkit` `expectRollback` and `expectReconciled` also check `result.status`.

### Added

#### Forms

- **`useFlowForm`.** `useFlowForm(flow, { parse, state, mapError })` in `mutaflow/react` runs a flow from `<form action>` through React `useActionState`.
  - **Client validation.** When `parse` throws `FlowFormValidationError`, the flow does not run and `fieldErrors` / `formErrors` are set.
  - **Server validation.** Failures returned by the action map to the same fields, and so do next-safe-action validation errors in both the flattened and the formatted shape.
  - **`values`.** The submitted text survives React's automatic form reset.
  - **Optimistic updates** work on top of `state`.
  - **Types.** Field names, values and the result are typed from the flow.
- **`formParser(schema)`** builds a typed `parse` from any Standard Schema (zod, valibot, arktype) without depending on one. `formDataToObject`, `FlowFormValidationError`, `isFlowFormValidationError` and `issuesToFormErrors` are also exported.

#### Server Actions

- **A failure protocol.** In production, Next.js hides the message of thrown errors, so expected failures are returned instead.
  - A Server Action returns `actionFailure({ code, message, fieldErrors, formErrors })`, a plain serializable object whose field names are typed from the input.
  - Or it throws `FlowActionError` inside `withActionFailures` or `withFlowContract`, which return it as a failure.
  - On the client, `runFlow` turns a returned failure into a `FlowActionError` for any action or adapter. The run settles as an error, rolls back, and is not retried.
  - The flow result type excludes `ActionFailure`.
  - Also exported: `unwrapActionResult`, `isActionFailure`, `isFlowActionError`, and the `ActionFailure` / `ActionResult` types.
- **Flow contracts.** Declare `invalidate` / `consistency` once with `defineFlowContract` in a module shared by server and client.
  - On the server, `withFlowContract(contract, action, bindings)` (or `createNextServerHelpers(...).withContract`) from `mutaflow/next/server` applies the contract after the action succeeds.
  - It invalidates nothing when the action fails. It returns `TResult | ActionFailure<TInput>`.
  - The client flow spreads the same contract into `createFlow`, so events report exactly what the server invalidated. Both sides use the same resolver, `resolveFlowContract`.
- **`forwardContext`.** `createServerActionAdapter(action, { forwardContext: true })` forwards the serializable `{ flowId, attempt }`. `name` can be set through the options.

#### Optimistic UI

- **`useOptimisticFlow`.** `useOptimisticFlow(flow, state, options)` in `mutaflow/react` runs a flow on top of React `useOptimistic` and transitions.
  - It takes Server Component data as the source of truth. React discards the optimistic state when the run ends.
  - There is no client store to hydrate and no `rollback` or `reconcile` to write.
- **`FlowRunOptions.applyOptimistic`** lets the caller own optimistic state. Events are still emitted.

#### Typed resources

- **`defineResource`.** `defineResource<Todo[]>("todos:list")` returns a `ResourceKey<Todo[]>`, which is the same string at runtime.
  - The value type flows into the store, `useResource`, the `optimistic.*` helpers, `optimistic` / `reconcile` callbacks, `useOptimisticFlow` and the testkit assertions.
  - Plain string keys keep working.
- **State type parameters.** `createFlow`, `FlowConfig`, `FlowDefinition` and `createNextSafeActionFlow` take optional state type parameters that are inferred from typed targets.
- **`target` is optional** in the `optimistic.*` helpers, because `useOptimisticFlow` does not need it.
- **Builder types.** The `tags` / `paths` builders are typed recursively: `tags.todos.byId(id)` no longer errors.

#### Monitoring and devtools

- **Event sinks.** `createMutationEventStore({ limit, sinks, onSinkError })` forwards every event to sinks as it is emitted. A sink that throws does not affect the flow.
- **`mutaflow/otel`.** `createOpenTelemetrySink({ tracer })` records each flow run as one span.
  - Intermediate events become span events.
  - The span carries status, attempts, duration, invalidations and consistency.
- **`mutaflow/sentry`.** `createSentrySink({ sentry })` adds a breadcrumb per event and captures failed runs as issues tagged with the flow name and stage. Expected failures (`FlowActionError`) and cancellations are not captured unless `captureError` says so.
- **No SDK dependencies.** Both sinks accept objects shaped like an OpenTelemetry `Tracer` or the Sentry SDK. Neither sends `input` or `result`.
- **`createFlow({ name })`** sets a stable flow name for events, devtools, spans and Sentry tags. Function names can be minified in production builds.
- **`serializeMutationEvent(event, options)`** returns a JSON-safe event that keeps error details.
- **`MutationEvent.durationMs`** is set on terminal events.
- **`FlowRunResult`** gains `status` (`"success" | "error" | "cancelled"`), `rolledBack` and `hookErrors`.
- **`@mutaflow/devtools`:**
  - shows run duration;
  - shows errors instead of `{}`;
  - has "Export log" (a JSON download) and "Clear" buttons;
  - exports `serializeEventLog(events)`.

### Fixed

- `runFlow` and hooks:
  - Errors thrown by `onError`, `afterError`, `onSettled` or `optimistic.rollback` no longer skip the remaining hooks or reject `runFlow`. They are collected in `result.hookErrors`.
  - An action that rejects with a falsy value (`throw undefined`) is reported as an error instead of a success.
  - `runFlow` removes its `abort` listener from the caller's `signal` when it settles.
  - `useFlow` always clears `pending` for a finished run and ignores results of runs started before `reset()`.
- Builders: `tags` and `paths` are no longer thenable (`await tags.todos` used to hang), and they serialize to `{ kind, value }` with `JSON.stringify`.

### Examples and tooling

- `examples/next-app` shows the recommended setup:
  - `useFlowForm` with field errors from the client and the server;
  - a flow contract;
  - `useOptimisticFlow` over cached Server Component data.

  It typechecks and builds on Next.js 15 again.
- `examples/published-next-app` uses the 0.2 APIs.
- CI:
  - builds the Next.js example;
  - runs type-level tests from `tests/types`;
  - runs the `node:test` files, which were never run before.

## 0.1.2

Documentation and consumer-demo polish across the Mutaflow ecosystem.

- Added the English concepts guide with Mermaid diagrams for mutation lifecycle, optimistic updates, Next cache integration, devtools, and testkit.
- Added the published Next.js consumer demo that installs `mutaflow` and `@mutaflow/devtools` from npm.
- Aligned package versions across `mutaflow`, `@mutaflow/devtools`, and `@mutaflow/testkit` to `0.1.2`.
- Updated companion package peer ranges to target `mutaflow@^0.1.2`.
- Updated npm-facing package docs to point at the new concepts guide and published consumer demo.

## 0.1.1

Packaging and release polish for the Mutaflow ecosystem.

- Normalized npm repository metadata to the `git+https` format expected by the npm registry.
- Updated the main package README to use absolute GitHub asset URLs so visuals render correctly outside the monorepo.
- Aligned `@mutaflow/devtools` and `@mutaflow/testkit` to version `0.1.1`.
- Updated companion package peer ranges to target `mutaflow@^0.1.1`.
- Prepared the packages for follow-up publishes from the `mutaflow` account.

## 0.1.0

First public early-adopter release.

### Core Runtime

- Added `createFlow`, `runFlow`, and `useFlow` as the core mutation orchestration primitives.
- Added optimistic helpers for `insert`, `update`, `remove`, and `replace`.
- Added optimistic resource stores and mutation event stores.
- Added rollback, reconcile, retries, cancellation, flow ids, and concurrent mutation handling.
- Added lifecycle hooks and middleware: `beforeRun`, `afterSuccess`, `afterError`, `onSettled`, and `middleware`.

### Next Integrations

- Added `mutaflow/next` tag and path builders.
- Added typed invalidation registries via `createInvalidationRegistry`, `defineTags`, and `definePaths`.
- Added consistency presets for read-your-own-writes behavior.
- Added `mutaflow/next/server` helpers for `revalidateTag`, `updateTag`, and `revalidatePath` integration.
- Added `mutaflow/next-safe-action` helper API and adapters.

### Ecosystem Packages

- Added `@mutaflow/devtools` with summary cards, grouped flows, filters, consistency visibility, invalidation visibility, and event inspection.
- Added `@mutaflow/testkit` with flow recording, event/resource assertions, invalidation checks, consistency checks, and summary assertions.

### Examples And Docs

- Added a basic example documenting API direction.
- Added a full Next App Router example with real server actions.
- Brought README content closer to release-ready landing page quality.
- Added release and versioning guidance for first public publish.
