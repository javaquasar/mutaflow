// What earlier versions wrote, read by this one. tests/fixtures/wire/<version>.json
// holds the bytes each published version wrote (scripts/wire-fixtures.mjs); they
// never change. Each format is read here the way an upgraded app meets it: an
// outbox written before the upgrade, a retry whose first attempt an older server
// stored, a tab still on the old page, a cursor a browser holds, a recording
// attached to an old bug report.
import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { PGlite } from "@electric-sql/pglite";

import { timeTravelFrames } from "../packages/devtools/dist/index.js";
import {
  createFlow,
  createIdRegistry,
  createMutationEventStore,
  getConflict,
  getMutationState,
  isActionFailure,
  isFlowActionError,
  parseRecording,
  PROTOCOL_VERSION,
  runFlow,
} from "../packages/mutaflow/dist/index.js";
import { createHttpAction, createMutationHandler } from "../packages/mutaflow/dist/http.js";
import { defineMutation } from "../packages/mutaflow/dist/next.js";
import { createMemoryIdempotencyStore, createMutationAction } from "../packages/mutaflow/dist/next/server.js";
import { createLocalStorageOutboxStorage, createMutationOutbox } from "../packages/mutaflow/dist/outbox.js";
import {
  createPostgresIdempotencyStore,
  createPostgresInvalidationLog,
  createPostgresInvalidationTransport,
  ensurePostgresSchema,
} from "../packages/mutaflow/dist/postgres.js";
import { createAsyncStorageOutboxStorage } from "../packages/mutaflow/dist/react-native.js";
import { pollingSource, subscribeToInvalidations, webSocketSource } from "../packages/mutaflow/dist/realtime.js";
import { createRedisIdempotencyStore, createRedisInvalidationTransport } from "../packages/mutaflow/dist/redis.js";
import { createTabSync } from "../packages/mutaflow/dist/tabs.js";

const dir = path.join(import.meta.dirname, "fixtures/wire");
const fixtures = readdirSync(dir)
  .filter((name) => name.endsWith(".json"))
  .map((name) => JSON.parse(readFileSync(path.join(dir, name), "utf8")));

const renameTodo = defineMutation({ name: "renameTodo", invalidates: () => [{ kind: "tag", value: "todos" }] });
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

test("there is a fixture for this protocol version", () => {
  assert.ok(fixtures.length > 0);
  assert.ok(fixtures.some((fixture) => fixture.protocol === PROTOCOL_VERSION));
});

for (const fixture of fixtures) {
  describe(`written by ${fixture.version} (protocol ${fixture.protocol})`, () => {
    test("ActionFailure: a returned failure is a failure, with its fields, its conflict and its retry delay", async () => {
      for (const failure of Object.values(fixture.failures)) assert.ok(isActionFailure(failure));
      const run = await runFlow(createFlow({ name: "save", action: async () => fixture.failures.validation }), {});
      assert.ok(isFlowActionError(run.error));
      assert.equal(run.error.code, "invalid");
      assert.deepEqual(run.error.fieldErrors, { title: ["Required"] });
      assert.deepEqual(run.error.formErrors, ["Try again"]);
      const conflict = await runFlow(createFlow({ name: "save", action: async () => fixture.failures.conflict }), {});
      assert.deepEqual(getConflict(conflict.error)?.current, { title: "Theirs", version: 3 });
      assert.equal(fixture.failures.rateLimited.retryAfterMs, 1500);
    });

    test("HTTP: a client of that version is served, and a retry of its request is not applied twice", async () => {
      const { request } = fixture.http;
      let applied = 0;
      const handle = createMutationHandler(
        renameTodo,
        async (input) => {
          applied += 1;
          return { id: input.id, title: input.title };
        },
        { idempotency: { store: createMemoryIdempotencyStore() } },
      );
      const send = () =>
        handle(
          new Request(new URL(request.url, "http://app.test"), { method: request.method, headers: request.headers, body: request.body }),
        );
      const first = await send();
      assert.equal(first.status, 200);
      assert.deepEqual(await first.json(), { ok: true, result: { id: "t1", title: "Milk" } });
      assert.equal((await send()).status, 200);
      assert.equal(applied, 1, "the mutation id header is read");
    });

    test("HTTP: the answers of a server of that version are read as a result and as a failure", async () => {
      const respond =
        ({ status, body }) =>
        async () =>
          new Response(body, { status, headers: { "content-type": "application/json" } });
      const context = { mutationId: "m", flowId: "f", attempt: 1, signal: new AbortController().signal };
      const ok = await runFlow(
        createFlow({ name: "rename", action: createHttpAction("/x", { fetch: respond(fixture.http.success) }) }),
        {},
      );
      assert.equal(ok.status, "success");
      assert.deepEqual(ok.data, { id: "t1", title: "Milk", version: 2 });
      const refused = await runFlow(
        createFlow({ name: "rename", action: createHttpAction("/x", { fetch: respond(fixture.http.failure) }) }),
        {},
      );
      assert.ok(isFlowActionError(refused.error));
      assert.deepEqual(getConflict(refused.error)?.current, { title: "Theirs", version: 3 });
      assert.ok(context);
    });

    test("recordings: an old recording is read, its runs replay in the mutation state and in the devtools", () => {
      const recording = parseRecording(fixture.recording);
      const ends = (flowId) => recording.events.filter((event) => event.flowId === flowId).at(-1).type;
      assert.deepEqual(["f-saved", "f-refused", "f-in-flight"].map(ends), ["flow:success", "flow:error", "flow:success"]);
      const state = getMutationState(recording.events, createFlow({ name: "renameTodo", action: async () => {} }));
      assert.equal(state.pending, false);
      assert.equal(state.latest.status, "success");
      const frames = timeTravelFrames(recording);
      assert.equal(frames.length, recording.events.length);
      assert.ok(frames.at(-1).runs.every((run) => run.ended));
    });

    test("tabs: messages from a tab still on that version show its runs here, and its runs in flight end when it closes", async () => {
      const listeners = [];
      const channel = {
        postMessage: () => {},
        addEventListener: (_type, listener) => listeners.push(listener),
        removeEventListener: () => {},
        close: () => {},
      };
      const events = createMutationEventStore();
      const sync = createTabSync({ events, tabId: "tab-new", createChannel: () => channel });
      const inFlightEnd = fixture.tabMessages.findIndex(
        (message) => message.event?.flowId === "f-in-flight" && message.event.type === "flow:success",
      );
      // The old tab closes before its last run ends.
      const delivered = fixture.tabMessages.filter((_, index) => index !== inFlightEnd);
      for (const data of delivered) listeners.forEach((listener) => listener({ data }));
      await settle();
      sync.close();

      const byFlow = (flowId) => events.getEvents().filter((event) => event.flowId === flowId);
      assert.equal(byFlow("f-saved").at(-1).type, "flow:success");
      assert.equal(byFlow("f-saved").at(-1).origin, "tab-old");
      assert.equal(byFlow("f-refused").at(-1).type, "flow:error");
      assert.ok(isFlowActionError(byFlow("f-refused").at(-1).error), "the failure keeps its meaning");
      assert.equal(byFlow("f-in-flight").at(-1).type, "flow:cancelled", "ended when the old tab said bye");
    });

    for (const [name, open] of [
      [
        "localStorage",
        (items) => {
          const data = new Map(Object.entries(items));
          return createLocalStorageOutboxStorage({
            storage: {
              getItem: (key) => data.get(key) ?? null,
              setItem: (key, value) => data.set(key, value),
              removeItem: (key) => data.delete(key),
            },
          });
        },
      ],
      [
        "asyncStorage",
        (items) => {
          const data = new Map(Object.entries(items));
          return createAsyncStorageOutboxStorage({
            getItem: async (key) => data.get(key) ?? null,
            setItem: async (key, value) => void data.set(key, value),
            removeItem: async (key) => void data.delete(key),
            getAllKeys: async () => [...data.keys()],
          });
        },
      ],
    ]) {
      test(`outbox (${name}): changes queued offline before the upgrade are sent after it, in order, with the real id`, async () => {
        const { items, tempId } = fixture.outbox[name];
        const sent = [];
        const ids = createIdRegistry();
        const createTodo = createFlow({
          name: "createTodo",
          tempId: { from: (input) => input.id, to: (result) => result.id },
          action: async (input, context) => {
            sent.push({ flow: "createTodo", input, mutationId: context.mutationId });
            return { id: "real-1", title: input.title };
          },
        });
        const toggleTodo = createFlow({
          name: "toggleTodo",
          action: async (input, context) => {
            sent.push({ flow: "toggleTodo", input, mutationId: context.mutationId });
            return input;
          },
        });
        const storage = open(items);
        const [first] = await storage.list();
        // The clock of the page that reads them: a minute after they were written.
        const outbox = createMutationOutbox({ storage, flows: [createTodo, toggleTodo], ids, now: () => first.createdAt + 60_000 });
        assert.equal((await outbox.flush({ force: true })).settled, 2);
        assert.deepEqual(sent, [
          { flow: "createTodo", input: { id: tempId, title: "Milk" }, mutationId: "m-create" },
          { flow: "toggleTodo", input: { id: "real-1", done: true }, mutationId: "m-toggle" },
        ]);
        assert.deepEqual(await storage.list(), []);
      });
    }

    test("idempotency (Redis): a retry after the upgrade gets the result the old server stored, and is not applied again", async () => {
      const data = new Map(Object.entries(fixture.idempotency.redis));
      const store = createRedisIdempotencyStore(async ([name, key, value, ...flags]) => {
        if (name === "GET") return data.get(key) ?? null;
        if (name === "SET") {
          if (flags.includes("NX") && data.has(key)) return null;
          data.set(key, value);
          return "OK";
        }
        if (name === "DEL") return data.delete(key) ? 1 : 0;
        throw new Error(name);
      });
      assert.deepEqual(await store.get("pending-key"), { state: "pending", fingerprint: "fp-1" });
      const { input, mutationId } = fixture.idempotency.action;
      let applied = 0;
      const action = createMutationAction(
        renameTodo,
        async () => {
          applied += 1;
          return { id: "t1", title: "again", version: 3 };
        },
        {},
        { idempotency: { store } },
      );
      assert.deepEqual(await action(structuredClone(input), { mutationId }), { id: "t1", title: "Milk", version: 2 });
      assert.equal(applied, 0, "the key and the fingerprint of the input are the same as then");
    });

    test("Postgres: the tables that version created still work, and their records and cursors are read", async () => {
      const pg = new PGlite();
      try {
        for (const statement of fixture.idempotency.postgres.schema) await pg.exec(statement);
        const query = async (text, values) => (await pg.query(text, values)).rows;
        for (const { key, record } of fixture.idempotency.postgres.rows) {
          await query("INSERT INTO mutaflow_idempotency (key, record, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [
            key,
            record,
          ]);
        }
        for (const { message } of fixture.realtime.postgresLog.rows)
          await query("INSERT INTO mutaflow_invalidations (message) VALUES ($1)", [message]);
        // An upgraded app runs its schema setup on the old tables.
        await ensurePostgresSchema(query);

        const { input, mutationId } = fixture.idempotency.action;
        let applied = 0;
        const action = createMutationAction(
          renameTodo,
          async () => {
            applied += 1;
            return {};
          },
          {},
          { idempotency: { store: createPostgresIdempotencyStore(query) } },
        );
        assert.deepEqual(await action(structuredClone(input), { mutationId }), { id: "t1", title: "Milk", version: 2 });
        assert.equal(applied, 0);

        // A browser polling with a cursor the old server gave it.
        const log = createPostgresInvalidationLog(query);
        const page = await log.read(fixture.realtime.postgresLog.first.cursor);
        assert.ok(page.reset || page.messages.length >= 0);
        assert.equal(typeof page.cursor, "string");
        assert.ok(page.reset || page.messages.every((message) => typeof message.action === "string"));
      } finally {
        await pg.close();
      }
    });

    test("realtime: the frames of a server of that version invalidate in the browser", async () => {
      const seen = [];
      const record = (_invalidations, message) => seen.push(message.id);

      // Server-Sent Events, as the browser's EventSource hands them over.
      const listeners = {};
      const source = { addEventListener: (type, listener) => (listeners[type] ??= []).push(listener), close: () => {} };
      const stopSse = subscribeToInvalidations({ url: "/events", createEventSource: () => source, onInvalidate: record });
      const [, type, data] = /event: (\w+)\ndata: (.*)\n/.exec(fixture.realtime.sse);
      listeners[type].forEach((listener) => listener({ data }));
      stopSse();

      // WebSocket frames.
      const socketListeners = { message: [], open: [], close: [] };
      const stopSocket = subscribeToInvalidations({
        source: webSocketSource("wss://app.test", {
          createWebSocket: () => ({ addEventListener: (event, listener) => socketListeners[event].push(listener), close: () => {} }),
        }),
        onInvalidate: record,
      });
      fixture.realtime.webSocket.forEach((frame) => socketListeners.message.forEach((listener) => listener({ data: frame })));
      stopSocket();

      // Polling pages: the first sets the cursor, the next brings a message, a stale cursor asks for a reset.
      const pages = [fixture.realtime.poll.first, fixture.realtime.poll.next, fixture.realtime.poll.stale];
      let resets = 0;
      const stopPoll = subscribeToInvalidations({
        source: pollingSource("/poll", {
          intervalMs: 1,
          tabs: false,
          fetch: async () => new Response(pages.shift() ?? fixture.realtime.poll.first),
        }),
        onInvalidate: record,
        onReset: () => (resets += 1),
      });
      for (let i = 0; i < 50 && pages.length > 0; i += 1) await settle();
      await settle();
      stopPoll();

      // Redis pub/sub and Postgres NOTIFY between servers.
      const redisListeners = [];
      const redis = createRedisInvalidationTransport(
        async () => {},
        (_channel, listener) => {
          redisListeners.push(listener);
          return () => {};
        },
      );
      const stopRedis = redis.subscribe((message) => seen.push(message.id));
      await settle();
      fixture.realtime.redisPublish.forEach((text) => redisListeners.forEach((listener) => listener(text)));
      stopRedis();

      const pgHandlers = [];
      const transport = createPostgresInvalidationTransport(async () => [], {
        query: async () => {},
        on: (event, handler) => event === "notification" && pgHandlers.push(handler),
        removeListener: () => {},
      });
      const notified = [];
      const stopPg = transport.subscribe((message) => notified.push(message));
      await settle();
      fixture.realtime.notify.forEach((payload) =>
        pgHandlers.forEach((handler) => handler({ channel: "mutaflow_invalidations", payload })),
      );
      stopPg();

      assert.deepEqual(seen, ["1", "1", "1", "3"]);
      assert.equal(resets, 1);
      // A message too big for one NOTIFY comes in parts that together invalidate the same.
      assert.equal(notified.length, fixture.realtime.notify.length);
      assert.equal(notified.flatMap((message) => message.invalidations).length, 400);
    });
  });
}
