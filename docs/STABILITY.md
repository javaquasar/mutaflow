# Stability and deprecation policy

This page says what you can rely on between releases, before and after 1.0.

## Stable and experimental APIs

Every export of every entry point is **stable** unless it is marked experimental:

- whole entry points listed in [`api/stability.json`](../api/stability.json): `mutaflow/realtime`, `mutaflow/query`, `mutaflow/swr`, `mutaflow/react-native` and `@mutaflow/eslint-plugin`;
- single exports with an `@experimental` TSDoc tag: `createActionClient` (`mutaflow/next/server`) and its types `ActionClient`, `ActionClientOptions` and `ActionClientMutationOptions`, added in 1.0.0-rc.7. `defineMutation` was experimental until 0.8;
- in `mutaflow/postgres`, what carries realtime invalidations, until `mutaflow/realtime` is stable: `createPostgresInvalidationTransport`, `createPostgresInvalidationLog`, `splitForNotify` and their option and connection types.

`mutaflow/saga` and the rest of `mutaflow/postgres` (idempotency, saga and rate limit stores, the schema) were experimental until 1.5.

The reports in [`api/`](../api) print both: an entry point's heading ends with "(experimental)", and a tagged export has `/** @experimental */` above it. CI fails when the public API changes without an update of those reports, so every change to it shows up in review.

| | Stable | Experimental |
|---|---|---|
| Breaking change | Major release only, after a deprecation (below) | Any minor release, listed under "Upgrading" in the changelog |
| New options, exports, overloads | Minor release | Minor release |
| Bug fixes | Patch release | Patch release |

Before 1.0, a minor release (0.6 → 0.7) may still break stable APIs, but only after the same deprecation, and the changelog says how to upgrade.

An experimental API becomes stable when it has been used in real apps for at least one minor release without a breaking change. That takes a line in the changelog and its removal from `api/stability.json` or its `@experimental` tag.

## Deprecations

A stable API is never removed or changed in a breaking way without warning:

1. It gets a `@deprecated` tag that says **since which version** and **what to use instead**: `@deprecated since 0.7: use createMutationOutbox({ store })`. `npm run api:check` rejects a `@deprecated` tag without "since x.y".
2. It keeps working for at least one minor release (before 1.0) or until the next major release (after 1.0). Editors strike it through; the changelog lists it under "Deprecated".
3. Then it may be removed, listed under "Removed" with the upgrade path.

## Wire formats

Some data leaves one process and is read by another, which may run a different version of mutaflow: a server deployed before its clients, a page that wrote its outbox before an upgrade, a recording attached to a bug report. These formats are versioned together as `PROTOCOL_VERSION` (now `1`), exported from `mutaflow`:

| Format | Shape |
|---|---|
| `ActionFailure` | `{ kind: "mutaflow.action-failure", message, code?, fieldErrors, formErrors, conflict?, retryAfterMs? }` |
| HTTP request (`createHttpAction`) | `POST` with `{ input }` as JSON and the `x-mutaflow-mutation-id` header |
| HTTP answer (`createMutationHandler`) | 200 `{ ok: true, result }`, or 4xx `{ ok: false, failure }` with an `ActionFailure` |
| Recordings | `{ format: "mutaflow.recording", version: 1, createdAt, events }` |
| Outbox entries | `{ mutationId, flowName, flowId, input, attempts, createdAt, nextAttemptAt, notBefore, lastError }` |
| Idempotency records | `{ state: "pending", fingerprint }` or `{ state: "done", fingerprint, result }` |
| Realtime messages | Server-Sent Events `event: invalidate` with `{ id, action, invalidations, mutationId, at }` as JSON; a stream starts with an `id:` line without an event, its position for `Last-Event-ID` |
| Realtime WebSocket frames (`hub.webSocket`) | `{ type: "invalidate", message }` or `{ type: "reset" }` as JSON; the browser may put `?since=` in the URL, the text of `hub.position()` |
| Realtime polling (`hub.pollResponse`) | `{ messages, cursor, reset }`; the browser keeps `cursor` and sends it back as `?after=` |
| Realtime between servers | Redis `PUBLISH` of the message as JSON, and `mutaflow:probe:<id>` from a subscriber checking its subscription, which others ignore; Postgres `NOTIFY` of the message as JSON, in parts with ids `<id>#<n>` when over 8000 bytes |
| Tab messages (`createTabSync`) | `{ type: "hello", tabId }`, `{ type: "event", tabId, event }` with a serialized event, `{ type: "bye", tabId }` on a `BroadcastChannel` named `mutaflow`; while a tab is open it holds the Web Lock `mutaflow:tab:<channel>:<tabId>`, and `tabs: true` uses `mutaflow:<flow name>:<key>` and the outbox `mutaflow:outbox:<name>` |
| Idempotency keys | `mutaflow:<mutation name>:<scope:><mutation id>`, with the fingerprint of the input as JSON with sorted object keys; saga progress under `mutaflow:saga:<saga name>:<scope:><mutation id>` |
| Stored outbox | `localStorage` key `mutaflow:outbox` (a JSON array of entries); AsyncStorage and MMKV keys `mutaflow:outbox:<mutation id>` and `mutaflow:outbox:#index` |
| Postgres tables | What `postgresSchema()` creates; `ensurePostgresSchema` on the tables of an earlier 1.x version leaves them working |

Within one protocol version these formats only gain optional fields, and readers ignore fields they do not know. Anything else (a renamed or removed field, a new required field, a different meaning) needs a new protocol version, and the old one stays readable for at least one major release. [`tests/wire-formats.test.mjs`](../tests/wire-formats.test.mjs) pins each format, so a change to one fails a test. And each published version leaves what it wrote in [`tests/fixtures/wire/`](../tests/fixtures/wire) (`npm run wire:fixtures`, required to publish): [`tests/wire-compat.test.mjs`](../tests/wire-compat.test.mjs) reads all of them with the current code, as an upgraded app meets them: an outbox written before the upgrade, a retry whose first attempt an older server stored, a tab still on the old page, a cursor a browser holds, an old recording.

## Since 1.0

Since 1.0.0 the stable APIs and protocol version 1 above are frozen under these rules: a stable API breaks only in a major release, after a deprecation. The experimental entry points and exports become stable in minor releases, one by one, as they get used in real apps.
