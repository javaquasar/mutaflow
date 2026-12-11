// Writes what this version of mutaflow puts on the wire or into storage, as it
// writes it, to tests/fixtures/wire/<version>.json. The file is committed and
// never changed: tests/wire-compat.test.mjs reads every such file with the
// current code, so a later release that cannot read what an earlier one wrote
// (an outbox from before an upgrade, a record in Redis, a tab still on the old
// page, a cursor a browser holds) fails a test.
//
// Run it once per release whose formats are new, before publishing it:
//   npm run build && node scripts/wire-fixtures.mjs
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { PGlite } from "@electric-sql/pglite";

import {
  actionFailure,
  conflictFailure,
  createFlow,
  createIdRegistry,
  createMutationEventStore,
  createRecording,
  PROTOCOL_VERSION,
  runFlow,
} from "../packages/mutaflow/dist/index.js";
import { createHttpAction, createMutationHandler } from "../packages/mutaflow/dist/http.js";
import { createTabSync } from "../packages/mutaflow/dist/tabs.js";
import { defineMutation } from "../packages/mutaflow/dist/next.js";
import { createMutationAction } from "../packages/mutaflow/dist/next/server.js";
import { createLocalStorageOutboxStorage, createMutationOutbox } from "../packages/mutaflow/dist/outbox.js";
import {
  createPostgresIdempotencyStore,
  createPostgresInvalidationLog,
  postgresSchema,
  splitForNotify,
} from "../packages/mutaflow/dist/postgres.js";
import { createAsyncStorageOutboxStorage } from "../packages/mutaflow/dist/react-native.js";
import { createInvalidationHub, createMemoryInvalidationLog } from "../packages/mutaflow/dist/realtime.js";
import { createRedisIdempotencyStore, createRedisInvalidationTransport } from "../packages/mutaflow/dist/redis.js";

const root = path.join(import.meta.dirname, "..");
const { version } = JSON.parse(readFileSync(path.join(root, "packages/mutaflow/package.json"), "utf8"));
const target = path.join(root, "tests/fixtures/wire", `${version}.json`);

const force = process.argv.includes("--force");
const exists = () =>
  `${path.relative(root, target)} exists. What a published version wrote does not change; pass --force only before it is published.`;

const offline = () => new TypeError("Failed to fetch");
const todos = [{ kind: "tag", value: "todos" }];
const message = (id, extra = {}) => ({
  id,
  action: "renameTodo",
  invalidations: todos,
  mutationId: `m-${id}`,
  at: 1_700_000_000_000,
  ...extra,
});

// --- ActionFailure ----------------------------------------------------------------

const failures = {
  validation: actionFailure({
    message: "Check the title",
    code: "invalid",
    fieldErrors: { title: ["Required"] },
    formErrors: ["Try again"],
  }),
  conflict: conflictFailure({ message: "Changed by someone else", current: { title: "Theirs", version: 3 } }),
  rateLimited: actionFailure({ message: "Slow down", code: "rate_limited", retryAfterMs: 1500 }),
};

// --- HTTP: what the client sends and what the handler answers --------------------

const renameTodo = defineMutation({ name: "renameTodo", invalidates: () => todos });
let captured;
await createHttpAction("/api/todos/rename", {
  fetch: async (url, init) => {
    captured = { url, method: init.method, headers: Object.fromEntries(new Headers(init.headers)), body: init.body };
    return new Response(JSON.stringify({ ok: true, result: { id: "t1", title: "Milk" } }), {
      headers: { "content-type": "application/json" },
    });
  },
})({ id: "t1", title: "Milk" }, { mutationId: "m-http-1", flowId: "f-1", attempt: 1, signal: new AbortController().signal });

const handle = createMutationHandler(renameTodo, async (input) =>
  input.title === "taken" ? failures.conflict : { id: input.id, title: input.title, version: 2 },
);
const answer = async (input) => {
  const response = await handle(
    new Request("http://app.test/api/todos/rename", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input }),
    }),
  );
  return { status: response.status, body: await response.text() };
};
const http = { request: captured, success: await answer({ id: "t1", title: "Milk" }), failure: await answer({ id: "t1", title: "taken" }) };

// --- Events, recordings and tab messages ---------------------------------------

const posted = [];
const channel = {
  postMessage: (data) => posted.push(JSON.parse(JSON.stringify(data))),
  addEventListener: () => {},
  removeEventListener: () => {},
  close: () => {},
};
const events = createMutationEventStore();
const sync = createTabSync({ events, tabId: "tab-old", createChannel: () => channel });
const saved = createFlow({ name: "renameTodo", action: async (input) => ({ id: input.id, title: input.title }) });
const refused = createFlow({ name: "renameTodo", action: async () => failures.validation });
await runFlow(saved, { id: "t1", title: "Milk" }, { events, flowId: "f-saved", mutationId: "m-saved" });
await runFlow(refused, { id: "t1", title: "" }, { events, flowId: "f-refused", mutationId: "m-refused" });
let hold;
const waiting = createFlow({ name: "renameTodo", action: () => new Promise((resolve) => (hold = resolve)) });
const inFlight = runFlow(waiting, { id: "t2", title: "Bread" }, { events, flowId: "f-in-flight", mutationId: "m-in-flight" });
await new Promise((resolve) => setTimeout(resolve, 5));
sync.close(); // the tab closes with a run in flight
hold({ id: "t2", title: "Bread" });
await inFlight;
const recording = JSON.stringify(createRecording(events));

// --- Outbox entries, as each storage keeps them -----------------------------------

async function queuedOffline(storage) {
  const ids = createIdRegistry();
  const createTodo = createFlow({
    name: "createTodo",
    tempId: { from: (input) => input.id, to: (result) => result.id },
    action: async () => {
      throw offline();
    },
  });
  const toggleTodo = createFlow({
    name: "toggleTodo",
    action: async () => {
      throw offline();
    },
  });
  const outbox = createMutationOutbox({ storage, flows: [createTodo, toggleTodo], ids });
  const tempId = ids.create();
  await Promise.all([
    runFlow(createTodo, { id: tempId, title: "Milk" }, { ids, outbox, flowId: "f-create", mutationId: "m-create" }),
    runFlow(toggleTodo, { id: tempId, done: true }, { ids, outbox, flowId: "f-toggle", mutationId: "m-toggle" }),
  ]);
  return tempId;
}

const local = new Map();
const localStorage = {
  getItem: (key) => local.get(key) ?? null,
  setItem: (key, value) => local.set(key, value),
  removeItem: (key) => local.delete(key),
};
const localTempId = await queuedOffline(createLocalStorageOutboxStorage({ storage: localStorage }));

const asyncData = new Map();
const asyncStorage = {
  getItem: async (key) => asyncData.get(key) ?? null,
  setItem: async (key, value) => void asyncData.set(key, value),
  removeItem: async (key) => void asyncData.delete(key),
  getAllKeys: async () => [...asyncData.keys()],
};
const asyncTempId = await queuedOffline(createAsyncStorageOutboxStorage(asyncStorage));

// --- Idempotency records -----------------------------------------------------------

const redisData = new Map();
const redis = createRedisIdempotencyStore(async ([name, key, value]) => {
  if (name === "GET") return redisData.get(key) ?? null;
  if (name === "SET") {
    redisData.set(key, value);
    return "OK";
  }
  return 1;
});
// Written by a real action, so the key (name and mutation id) and the fingerprint
// of the input are the ones a retry after an upgrade must find again.
const idempotentInput = { id: "t1", title: "Milk", tags: ["b", "a"], note: { z: 1, a: 2 } };
const idempotentAction = (store) =>
  createMutationAction(renameTodo, async (input) => ({ id: input.id, title: input.title, version: 2 }), {}, { idempotency: { store } });
await idempotentAction(redis)(idempotentInput, { mutationId: "m-retry" });
await redis.claim("pending-key", "fp-1", 60_000);

const pg = new PGlite();
const schema = postgresSchema();
for (const statement of schema) await pg.exec(statement);
const query = async (text, values) => (await pg.query(text, values)).rows;
const postgres = createPostgresIdempotencyStore(query);
await idempotentAction(postgres)(idempotentInput, { mutationId: "m-retry" });
await postgres.claim("pending-key", "fp-1", 60_000);
const idempotencyRows = await query("SELECT key, record::text AS record FROM mutaflow_idempotency ORDER BY key");

// --- Realtime -------------------------------------------------------------------------

const hub = createInvalidationHub({ log: createMemoryInvalidationLog() });
const controller = new AbortController();
const reader = hub.sseResponse(new Request("http://app.test/events", { signal: controller.signal })).body.getReader();
const frames = [];
hub.webSocket({ send: (text) => frames.push(text), addEventListener: () => {} });
const firstPage = await (await hub.pollResponse(new Request("http://app.test/poll"))).text();
await hub.publish(message("1"));
let sse = "";
while (!sse.includes("event: invalidate")) sse += new TextDecoder().decode((await reader.read()).value);
controller.abort();
const { cursor } = JSON.parse(firstPage);
const nextPage = await (await hub.pollResponse(new Request(`http://app.test/poll?after=${encodeURIComponent(cursor)}`))).text();
const stalePage = await (await hub.pollResponse(new Request("http://app.test/poll?after=999999"))).text();
hub.close();

const pgLog = createPostgresInvalidationLog(query);
const pgFirst = await pgLog.read(undefined);
await pgLog.append(message("2"));
const pgNext = await pgLog.read(pgFirst.cursor);
const logRows = await query("SELECT message::text AS message FROM mutaflow_invalidations ORDER BY seq");

const redisPublished = [];
await createRedisInvalidationTransport(
  async (command) => void redisPublished.push(command),
  async () => () => {},
).publish(message("3"));

const big = message("4", { invalidations: Array.from({ length: 400 }, (_, index) => ({ kind: "tag", value: `todo:${index}` })) });

const fixture = {
  version,
  protocol: PROTOCOL_VERSION,
  failures,
  http,
  recording,
  tabMessages: posted,
  outbox: {
    localStorage: { tempId: localTempId, items: Object.fromEntries(local) },
    asyncStorage: { tempId: asyncTempId, items: Object.fromEntries(asyncData) },
  },
  idempotency: {
    action: { name: "renameTodo", mutationId: "m-retry", input: idempotentInput },
    redis: Object.fromEntries(redisData),
    postgres: { schema, rows: idempotencyRows },
  },
  realtime: {
    sse: sse.slice(sse.indexOf("id: ")),
    webSocket: frames,
    poll: { first: firstPage, next: nextPage, stale: stalePage },
    postgresLog: { first: pgFirst, next: pgNext, rows: logRows },
    redisPublish: redisPublished.map((command) => command[2]),
    notify: splitForNotify(big),
  },
};

mkdirSync(path.dirname(target), { recursive: true });
try {
  // "wx" fails if the file is there, so no check can go stale before the write.
  writeFileSync(target, `${JSON.stringify(fixture, null, 2)}\n`, { flag: force ? "w" : "wx" });
} catch (error) {
  await pg.close();
  if (error.code !== "EEXIST") throw error;
  console.error(exists());
  process.exit(1);
}
console.log(`Wrote ${path.relative(root, target)}.`);
await pg.close();
