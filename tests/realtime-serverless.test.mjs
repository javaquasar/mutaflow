// Realtime beyond one long-running server: polling from a log (memory or
// Postgres), WebSockets, Pusher and Ably channels, and Postgres LISTEN/NOTIFY
// between instances.
import test from "node:test";
import assert from "node:assert/strict";

import { PGlite } from "@electric-sql/pglite";

import { createFlow, createMutationEventStore, runFlow } from "../packages/mutaflow/dist/index.js";
import {
  ablySource,
  createInvalidationHub,
  createMemoryInvalidationLog,
  pollingSource,
  pusherSource,
  subscribeToInvalidations,
  webSocketSource,
} from "../packages/mutaflow/dist/realtime.js";
import {
  createPostgresInvalidationLog,
  createPostgresInvalidationTransport,
  ensurePostgresSchema,
  prunePostgresStores,
} from "../packages/mutaflow/dist/postgres.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const todos = [{ kind: "tag", value: "todos" }];

async function until(check, what) {
  for (let i = 0; i < 200; i += 1) {
    if (check()) return;
    await sleep(5);
  }
  assert.fail(`timed out waiting for ${what}`);
}

/** `fetch` that calls the route handler directly, as the browser would over HTTP. */
const routeFetch = (handler) => async (url) => handler(new Request(new URL(url, "http://app.test")));

test("polling: the first answer sets the cursor, later ones bring other users' changes", async () => {
  const hub = createInvalidationHub({ log: createMemoryInvalidationLog() });
  await hub.publish({ action: "old", invalidations: todos });

  const events = createMutationEventStore();
  await runFlow(createFlow({ name: "renameTodo", action: async () => ({}) }), {}, { events, mutationId: "mine" });

  const seen = [];
  const stop = subscribeToInvalidations({
    source: pollingSource("/api/invalidations", { intervalMs: 10, fetch: routeFetch((request) => hub.pollResponse(request)) }),
    events,
    onInvalidate: (_, message) => seen.push(message.action),
  });

  await sleep(30);
  await hub.publish({ action: "renameTodo", invalidations: todos, mutationId: "mine" });
  await hub.publish({ action: "deleteTodo", invalidations: todos, mutationId: "theirs" });
  await until(() => seen.length === 1, "the other user's change");
  await sleep(30);
  stop();

  assert.deepEqual(seen, ["deleteTodo"], "history before subscribing and this browser's own change are skipped");
});

test("polling: a cursor that fell out of the log asks for a reset", async () => {
  const hub = createInvalidationHub({ log: createMemoryInvalidationLog(2) });
  await hub.publish({ id: "a", action: "a", invalidations: todos });
  const cursor = (await (await hub.pollResponse(new Request("http://app.test/poll"))).json()).cursor;
  assert.equal(cursor, "a");

  for (const id of ["b", "c", "d"]) await hub.publish({ id, action: id, invalidations: todos });
  assert.deepEqual(await (await hub.pollResponse(new Request("http://app.test/poll?after=a"))).json(), { messages: [], cursor: "d", reset: true });

  const page = await (await hub.pollResponse(new Request("http://app.test/poll?after=c"), { filter: (message) => message.action !== "d" })).json();
  assert.deepEqual(page, { messages: [], cursor: "d", reset: false }, "filtered out, but the cursor moves on");
});

test("pollResponse without a log is a mistake", async () => {
  await assert.rejects(createInvalidationHub().pollResponse(new Request("http://app.test/poll")), /needs a `log`/);
});

test("WebSocket: the hub sends JSON frames; the client reconnects and asks for a reset", async () => {
  const hub = createInvalidationHub();
  const sockets = [];
  const createWebSocket = () => {
    const listeners = { message: [], close: [] };
    // The server end of the same socket, as hub.webSocket sees it.
    const server = {
      send: (text) => listeners.message.forEach((listener) => listener({ data: text })),
      closeListeners: [],
      addEventListener(type, listener) { this.closeListeners.push(listener); },
    };
    const client = {
      addEventListener: (type, listener) => listeners[type].push(listener),
      close: () => { listeners.close.forEach((listener) => listener()); server.closeListeners.forEach((listener) => listener()); },
    };
    hub.webSocket(server, { filter: (message) => message.action !== "secret" });
    sockets.push(client);
    return client;
  };

  const seen = [];
  let resets = 0;
  const stop = subscribeToInvalidations({
    source: webSocketSource("wss://app.test/ws", { createWebSocket, reconnectMs: 5 }),
    onInvalidate: (_, message) => seen.push(message.action),
    onReset: () => { resets += 1; },
  });

  await hub.publish({ action: "renameTodo", invalidations: todos });
  await hub.publish({ action: "secret", invalidations: todos });
  assert.deepEqual(seen, ["renameTodo"]);

  sockets[0].close(); // the connection drops
  await until(() => sockets.length === 2, "a reconnect");
  assert.equal(resets, 1);
  await hub.publish({ action: "deleteTodo", invalidations: todos });
  assert.deepEqual(seen, ["renameTodo", "deleteTodo"], "the old socket is no longer subscribed");

  stop();
  await sleep(20);
  assert.equal(sockets.length, 2, "no reconnect after stop");
});

test("Pusher and Ably channels deliver once per message, even when it comes twice", async () => {
  const bound = new Map();
  const pusherChannel = { bind: (event, callback) => bound.set(callback, event), unbind: (event, callback) => bound.delete(callback) };
  const ablyListeners = new Set();
  const ablyChannel = { subscribe: (event, listener) => ablyListeners.add(listener), unsubscribe: (event, listener) => ablyListeners.delete(listener) };

  const seen = [];
  const stopPusher = subscribeToInvalidations({ source: pusherSource(pusherChannel), onInvalidate: (_, message) => seen.push(`pusher:${message.id}`) });
  const stopAbly = subscribeToInvalidations({ source: ablySource(ablyChannel), onInvalidate: (_, message) => seen.push(`ably:${message.id}`) });

  const message = { id: "m1", action: "renameTodo", invalidations: todos, at: 1 };
  for (const callback of bound.keys()) { callback(message); callback(message); callback("not json"); }
  for (const listener of ablyListeners) { listener({ data: message }); listener({ data: JSON.stringify({ ...message, id: "m2" }) }); }

  assert.deepEqual(seen, ["pusher:m1", "ably:m1", "ably:m2"]);
  stopPusher();
  stopAbly();
  assert.equal(bound.size, 0);
  assert.equal(ablyListeners.size, 0);
});

test("subscribeToInvalidations needs a url or a source", () => {
  assert.throws(() => subscribeToInvalidations({ onInvalidate() {} }), /pass `url` or `source`/);
});

test("Postgres log: serverless instances write, a polling browser reads in order", async () => {
  const db = new PGlite();
  try {
    await ensurePostgresSchema(db);
    // Two "serverless instances": separate hubs, nothing shared but the table.
    // maxAgeMs: as given to prunePostgresStores below.
    const instanceA = createInvalidationHub({ log: createPostgresInvalidationLog(db, { maxAgeMs: 200 }) });
    const instanceB = createInvalidationHub({ log: createPostgresInvalidationLog(db, { maxAgeMs: 200 }) });

    const first = await (await instanceB.pollResponse(new Request("http://app.test/poll"))).json();
    assert.deepEqual({ ...first, cursor: undefined }, { messages: [], cursor: undefined, reset: false });
    assert.match(first.cursor, /^\d+\.0\.\d+$/, "txid.seq.time");

    await instanceA.publish({ action: "renameTodo", invalidations: todos });
    await instanceB.publish({ action: "deleteTodo", invalidations: todos });
    await instanceA.publish({ action: "createTodo", invalidations: todos });

    const page = await (await instanceB.pollResponse(new Request(`http://app.test/poll?after=${first.cursor}`), { limit: 2 })).json();
    assert.deepEqual(page.messages.map((message) => message.action), ["renameTodo", "deleteTodo"]);
    assert.equal(page.reset, false);
    const next = await (await instanceA.pollResponse(new Request(`http://app.test/poll?after=${page.cursor}`))).json();
    assert.deepEqual(next.messages.map((message) => message.action), ["createTodo"]);
    const empty = await (await instanceA.pollResponse(new Request(`http://app.test/poll?after=${next.cursor}`))).json();
    assert.deepEqual({ messages: empty.messages, reset: empty.reset }, { messages: [], reset: false });
    assert.equal(empty.cursor.split(".").slice(0, 2).join("."), next.cursor.split(".").slice(0, 2).join("."), "the same place, a newer time");

    // Rows older than the limit are pruned: a client that was away that long resets.
    await sleep(220);
    assert.equal(await prunePostgresStores(db, {}, { invalidationsMaxAgeMs: 200 }), 3);
    await instanceA.publish({ action: "later", invalidations: todos });
    const away = await (await instanceA.pollResponse(new Request(`http://app.test/poll?after=${first.cursor}`))).json();
    assert.equal(away.reset, true);
    // A client that keeps polling never resets: its cursor's time moves on.
    const recent = await (await instanceA.pollResponse(new Request(`http://app.test/poll?after=${empty.cursor.replace(/\d+$/, String(Date.now()))}`))).json();
    assert.equal(recent.reset, false);
    assert.deepEqual(away.messages.map((message) => message.action), ["later"]);
  } finally {
    await db.close();
  }
});

test("Postgres LISTEN/NOTIFY carries messages between hubs", async () => {
  const db = new PGlite();
  try {
    const hubA = createInvalidationHub({ transport: createPostgresInvalidationTransport(db, db) });
    const hubB = createInvalidationHub({ transport: createPostgresInvalidationTransport(db, db) });
    const seen = [];
    hubB.subscribe((message) => seen.push(message.action));
    await sleep(50); // LISTEN runs in the background

    await hubA.publish({ action: "renameTodo", invalidations: todos });
    await until(() => seen.length === 1, "the notification");
    assert.deepEqual(seen, ["renameTodo"]);

    hubB.close();
    await sleep(20);
    await hubA.publish({ action: "deleteTodo", invalidations: todos });
    await sleep(50);
    assert.deepEqual(seen, ["renameTodo"], "a closed hub hears nothing");
    hubA.close();
  } finally {
    await db.close();
  }

  assert.throws(() => createPostgresInvalidationTransport(async () => [], { listen: async () => () => {} }, { channel: "bad-name;" }), /not a valid channel name/);
});

test("Postgres LISTEN/NOTIFY with a pg-style client: on('notification') and LISTEN", async () => {
  const handlers = new Set();
  const statements = [];
  const listener = {
    query: async (text) => { statements.push(text); },
    on: (event, handler) => handlers.add(handler),
    removeListener: (event, handler) => handlers.delete(handler),
  };
  const sent = [];
  const transport = createPostgresInvalidationTransport(async (text, values) => { sent.push(values); return []; }, listener, { channel: "todos_changes" });

  const seen = [];
  const stop = transport.subscribe((message) => seen.push(message.action));
  await sleep(5);
  assert.deepEqual(statements, ['LISTEN "todos_changes"']);

  await transport.publish({ id: "1", action: "renameTodo", invalidations: todos, at: 1 });
  assert.equal(sent[0][0], "todos_changes");
  for (const handler of handlers) {
    handler({ channel: "todos_changes", payload: sent[0][1] });
    handler({ channel: "other", payload: sent[0][1] });
  }
  assert.deepEqual(seen, ["renameTodo"]);

  stop();
  await sleep(5);
  assert.deepEqual(statements, ['LISTEN "todos_changes"', 'UNLISTEN "todos_changes"']);
  assert.equal(handlers.size, 0);
});
