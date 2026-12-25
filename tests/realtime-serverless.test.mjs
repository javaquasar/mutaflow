// Realtime beyond one long-running server: polling from a log (memory or
// Postgres), WebSockets, Pusher and Ably channels, and Postgres LISTEN/NOTIFY
// between instances.
import test, { describe } from "node:test";
import assert from "node:assert/strict";

import { PGlite } from "@electric-sql/pglite";

import "./helpers/web-locks.mjs";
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

async function until(check, what, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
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
  assert.deepEqual(await (await hub.pollResponse(new Request("http://app.test/poll?after=a"))).json(), {
    messages: [],
    cursor: "d",
    reset: true,
  });

  const page = await (
    await hub.pollResponse(new Request("http://app.test/poll?after=c"), { filter: (message) => message.action !== "d" })
  ).json();
  assert.deepEqual(page, { messages: [], cursor: "d", reset: false }, "filtered out, but the cursor moves on");
});

test("pollResponse without a log is a mistake", async () => {
  await assert.rejects(createInvalidationHub().pollResponse(new Request("http://app.test/poll")), /needs a `log`/);
});

test("WebSocket: the hub sends JSON frames; the client reconnects and asks for a reset", async () => {
  const hub = createInvalidationHub();
  const sockets = [];
  const createWebSocket = () => {
    const listeners = { open: [], message: [], close: [] };
    // The server end of the same socket, as hub.webSocket sees it.
    const server = {
      send: (text) => listeners.message.forEach((listener) => listener({ data: text })),
      closeListeners: [],
      addEventListener(type, listener) {
        this.closeListeners.push(listener);
      },
    };
    const client = {
      addEventListener: (type, listener) => listeners[type].push(listener),
      close: () => {
        listeners.close.forEach((listener) => listener());
        server.closeListeners.forEach((listener) => listener());
      },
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
    onReset: () => {
      resets += 1;
    },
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
  const ablyChannel = {
    subscribe: (event, listener) => ablyListeners.add(listener),
    unsubscribe: (event, listener) => ablyListeners.delete(listener),
  };

  const seen = [];
  const stopPusher = subscribeToInvalidations({
    source: pusherSource(pusherChannel),
    onInvalidate: (_, message) => seen.push(`pusher:${message.id}`),
  });
  const stopAbly = subscribeToInvalidations({
    source: ablySource(ablyChannel),
    onInvalidate: (_, message) => seen.push(`ably:${message.id}`),
  });

  const message = { id: "m1", action: "renameTodo", invalidations: todos, at: 1 };
  for (const callback of bound.keys()) {
    callback(message);
    callback(message);
    callback("not json");
  }
  for (const listener of ablyListeners) {
    listener({ data: message });
    listener({ data: JSON.stringify({ ...message, id: "m2" }) });
  }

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
    assert.deepEqual(
      page.messages.map((message) => message.action),
      ["renameTodo", "deleteTodo"],
    );
    assert.equal(page.reset, false);
    const next = await (await instanceA.pollResponse(new Request(`http://app.test/poll?after=${page.cursor}`))).json();
    assert.deepEqual(
      next.messages.map((message) => message.action),
      ["createTodo"],
    );
    const empty = await (await instanceA.pollResponse(new Request(`http://app.test/poll?after=${next.cursor}`))).json();
    assert.deepEqual({ messages: empty.messages, reset: empty.reset }, { messages: [], reset: false });
    assert.equal(
      empty.cursor.split(".").slice(0, 2).join("."),
      next.cursor.split(".").slice(0, 2).join("."),
      "the same place, a newer time",
    );

    // Rows older than the limit are pruned: a client that was away that long resets.
    await sleep(220);
    assert.equal(await prunePostgresStores(db, {}, { invalidationsMaxAgeMs: 200 }), 3);
    await instanceA.publish({ action: "later", invalidations: todos });
    const away = await (await instanceA.pollResponse(new Request(`http://app.test/poll?after=${first.cursor}`))).json();
    assert.equal(away.reset, true);
    // A client that keeps polling never resets: its cursor's time moves on.
    const recent = await (
      await instanceA.pollResponse(new Request(`http://app.test/poll?after=${empty.cursor.replace(/\d+$/, String(Date.now()))}`))
    ).json();
    assert.equal(recent.reset, false);
    assert.deepEqual(
      away.messages.map((message) => message.action),
      ["later"],
    );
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

  assert.throws(
    () => createPostgresInvalidationTransport(async () => [], { listen: async () => () => {} }, { channel: "bad-name;" }),
    /not a valid channel name/,
  );
});

/** A pg Client as the transport sees it: events by name, the statements it ran, and end(). */
function createFakePgClient() {
  const handlers = { notification: new Set(), error: new Set(), end: new Set() };
  return {
    statements: [],
    ended: false,
    handlers,
    query: async function (text) {
      this.statements.push(text);
    },
    on(event, handler) {
      handlers[event].add(handler);
    },
    removeListener(event, handler) {
      handlers[event].delete(handler);
    },
    async end() {
      this.ended = true;
    },
    notify(channel, payload) {
      for (const handler of handlers.notification) handler({ channel, payload });
    },
    drop() {
      for (const handler of handlers.error) handler(new Error("Connection terminated unexpectedly"));
      for (const handler of handlers.end) handler();
    },
  };
}

test("Postgres LISTEN/NOTIFY with a pg-style client: on('notification') and LISTEN", async () => {
  const listener = createFakePgClient();
  const sent = [];
  const transport = createPostgresInvalidationTransport(
    async (text, values) => {
      sent.push(values);
      return [];
    },
    listener,
    { channel: "todos_changes" },
  );

  const seen = [];
  const stop = transport.subscribe((message) => seen.push(message.action));
  await sleep(5);
  assert.deepEqual(listener.statements, ['LISTEN "todos_changes"']);

  await transport.publish({ id: "1", action: "renameTodo", invalidations: todos, at: 1 });
  assert.equal(sent[0][0], "todos_changes");
  listener.notify("todos_changes", sent[0][1]);
  listener.notify("other", sent[0][1]);
  assert.deepEqual(seen, ["renameTodo"]);

  stop();
  await sleep(5);
  assert.deepEqual(listener.statements, ['LISTEN "todos_changes"', 'UNLISTEN "todos_changes"']);
  assert.equal(listener.handlers.notification.size + listener.handlers.error.size + listener.handlers.end.size, 0);
  assert.equal(listener.ended, false, "a client it was given is not closed");
});

test("a dropped LISTEN connection is replaced, and the hub tells its clients to refresh", async () => {
  const clients = [];
  let failNext = false;
  const connect = async () => {
    if (failNext) {
      failNext = false;
      throw new Error("ECONNREFUSED");
    }
    const client = createFakePgClient();
    clients.push(client);
    return client;
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    const hub = createInvalidationHub({ transport: createPostgresInvalidationTransport(async () => [], connect, { reconnectMs: 5 }) });
    const seen = [];
    let resets = 0;
    hub.subscribe(
      (message) => seen.push(message.action),
      () => {
        resets += 1;
      },
    );
    const response = hub.sseResponse(new Request("http://app.test/events"));
    const reader = response.body.getReader();
    await until(() => clients.length === 1 && clients[0].statements.length === 1, "LISTEN");

    clients[0].notify("mutaflow_invalidations", JSON.stringify({ id: "1", action: "renameTodo", invalidations: todos, at: 1 }));
    failNext = true; // the first reconnect fails too
    clients[0].drop();
    assert.equal(resets, 2, "one when it began to listen, and one as soon as it drops");
    await until(() => clients.length === 2 && clients[1].statements.length === 1, "a new connection");
    assert.equal(resets, 3, "and again when it is back: messages sent meanwhile are lost");

    clients[1].notify("mutaflow_invalidations", JSON.stringify({ id: "2", action: "deleteTodo", invalidations: todos, at: 2 }));
    assert.deepEqual(seen, ["renameTodo", "deleteTodo"]);

    let text = "";
    while (!text.includes("event: reset")) text += new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();

    hub.close();
    await sleep(10);
    assert.equal(clients[1].ended, true, "a connection it opened is closed");
    await sleep(20);
    assert.equal(clients.length, 2, "no reconnect after close");
  } finally {
    console.warn = warn;
  }
});

test("a dropped pg Client that was passed in reports the gap and says how to reconnect", async () => {
  const listener = createFakePgClient();
  const errors = [];
  const error = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  try {
    let gaps = 0;
    createPostgresInvalidationTransport(async () => [], listener).subscribe(
      () => {},
      () => {
        gaps += 1;
      },
    );
    await sleep(5);
    assert.equal(gaps, 1, "when it began to listen");
    listener.drop();
    assert.equal(gaps, 2);
    assert.match(errors.join(" "), /Pass a function that connects/);
  } finally {
    console.error = error;
  }
});

test("WebSocket clients get a reset frame when the hub's transport lost messages", async () => {
  let gap;
  const transport = {
    publish() {},
    subscribe(listener, onGap) {
      gap = onGap;
      return () => {};
    },
  };
  const hub = createInvalidationHub({ transport });
  const frames = [];
  hub.webSocket({ send: (text) => frames.push(JSON.parse(text)), addEventListener() {} });
  gap();
  assert.deepEqual(frames, [{ type: "reset" }]);

  let resets = 0;
  const listeners = [];
  const socket = { addEventListener: (type, listener) => type === "message" && listeners.push(listener), close() {} };
  const stop = webSocketSource("wss://app.test", { createWebSocket: () => socket }).listen(
    () => {},
    () => {
      resets += 1;
    },
  );
  listeners[0]({ data: JSON.stringify({ type: "reset" }) });
  assert.equal(resets, 1);
  stop();
});

test("a message over NOTIFY's 8000-byte limit is sent in parts that together invalidate the same", async () => {
  const { splitForNotify } = await import("../packages/mutaflow/dist/postgres.js");
  const many = Array.from({ length: 600 }, (_, index) => ({ kind: "tag", value: `todos:item:${index}:${"x".repeat(10)}` }));
  const message = { id: "big", action: "importTodos", invalidations: many, mutationId: "m-1", at: 1 };

  const parts = splitForNotify(message).map((text) => JSON.parse(text));
  assert.ok(parts.length > 1);
  for (const [index, part] of parts.entries()) {
    assert.ok(Buffer.byteLength(JSON.stringify(part)) < 7900);
    assert.equal(part.id, `big#${index + 1}`);
    assert.equal(part.mutationId, "m-1", "the browser that made it still skips every part");
  }
  assert.deepEqual(
    parts.flatMap((part) => part.invalidations),
    many,
  );
  assert.deepEqual(splitForNotify({ ...message, invalidations: todos }), [JSON.stringify({ ...message, invalidations: todos })]);
  assert.throws(
    () => splitForNotify({ ...message, invalidations: [{ kind: "tag", value: "x".repeat(9000) }] }),
    /over the 7900-byte NOTIFY limit/,
  );
});

describe("sources back off and share one poller", () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * Fake setTimeout and Date, and no jitter, so the waits are exact and do not
   * depend on how busy the machine is. `advance(ms)` moves the clock one
   * millisecond at a time and lets promises settle in between.
   */
  const fakeClock = (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
    t.mock.method(Math, "random", () => 0.5); // jitter(ms) === ms
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    return async (ms) => {
      await settle();
      for (let i = 0; i < ms; i += 1) {
        t.mock.timers.tick(1);
        await settle();
      }
    };
  };
  const gapsOf = (times) => times.slice(1).map((time, i) => time - times[i]);

  test("a WebSocket that keeps failing waits longer each time, and starts over once it opens", async (t) => {
    const advance = fakeClock(t);
    const opened = [];
    const sockets = [];
    let accept = false;
    const createWebSocket = () => {
      const listeners = { open: [], message: [], close: [] };
      const socket = {
        addEventListener: (type, listener) => listeners[type].push(listener),
        emit: (type) => listeners[type].forEach((listener) => listener()),
        close() {},
      };
      opened.push(Date.now());
      sockets.push(socket);
      queueMicrotask(() => socket.emit(accept ? "open" : "close"));
      return socket;
    };
    const stop = webSocketSource("wss://app.test/ws", { createWebSocket, reconnectMs: 10, maxReconnectMs: 80 }).listen(
      () => {},
      () => {},
    );

    try {
      await advance(10 + 20 + 40 + 80 + 80);
      assert.deepEqual(gapsOf(opened), [10, 20, 40, 80, 80], "doubles from 10 ms, up to 80 ms");

      // The next try opens; when that socket closes, the wait starts over at 10 ms.
      accept = true;
      await advance(80);
      assert.equal(opened.length, 7);
      accept = false;
      sockets.at(-1).emit("close");
      await advance(10 + 20);
      assert.deepEqual(gapsOf(opened.slice(6)), [10, 20]);
    } finally {
      stop();
    }
  });

  test("failed polls wait longer each time, and an answer brings the interval back", async (t) => {
    const advance = fakeClock(t);
    const times = [];
    let failing = true;
    const fetch = async () => {
      times.push(Date.now());
      if (failing) return new Response("busy", { status: 503 });
      return Response.json({ messages: [], cursor: "c", reset: false });
    };
    const stop = pollingSource("/poll", { intervalMs: 10, maxIntervalMs: 80, fetch, tabs: false }).listen(
      () => {},
      () => {},
    );

    try {
      await advance(20 + 40 + 80 + 80);
      assert.deepEqual(gapsOf(times), [20, 40, 80, 80], "doubles from 20 ms after the first failure, up to 80 ms");

      failing = false;
      const answeredFrom = times.length;
      await advance(80 + 10 + 10 + 10);
      assert.deepEqual(gapsOf(times.slice(answeredFrom - 1)), [80, 10, 10, 10], "every 10 ms again after an answer");
    } finally {
      stop();
    }
  });

  test("tabs of one browser make one request per interval, and all of them get the messages", async () => {
    const locks = navigator.locks; // Node's Web Locks: the tabs here share one process, like tabs share a browser
    const channels = new Set();
    const createChannel = (name) => {
      const channel = {
        listeners: [],
        postMessage(data) {
          for (const other of channels)
            if (other !== channel && other.name === name) other.listeners.forEach((listener) => listener({ data: structuredClone(data) }));
        },
        addEventListener(type, listener) {
          channel.listeners.push(listener);
        },
        close() {
          channels.delete(channel);
        },
        name,
      };
      channels.add(channel);
      return channel;
    };

    const log = createMemoryInvalidationLog();
    const hub = createInvalidationHub({ log });
    let requests = 0;
    const fetch = routeFetch((request) => {
      requests += 1;
      return hub.pollResponse(request);
    });
    const received = [[], [], []];
    const stops = received.map((messages) =>
      pollingSource("/poll", { intervalMs: 20, fetch, tabs: { locks, createChannel } }).listen(
        (message) => messages.push(message.action),
        () => {},
      ),
    );

    await sleep(60);
    await hub.publish({ action: "m-1", invalidations: todos });
    await sleep(80);
    assert.deepEqual(received, [["m-1"], ["m-1"], ["m-1"]]);
    assert.ok(requests <= 8, `one poller, not three: ${requests} requests`);

    // The polling tab closes: another one takes over and nothing is missed.
    stops[0]();
    await hub.publish({ action: "m-2", invalidations: todos });
    await sleep(100);
    assert.deepEqual(received.slice(1), [
      ["m-1", "m-2"],
      ["m-1", "m-2"],
    ]);
    stops.slice(1).forEach((stop) => stop());
  });
});

test("polling an empty memory log does not lose the first message", async () => {
  const hub = createInvalidationHub({ log: createMemoryInvalidationLog() });
  const seen = [];
  const stop = pollingSource("/poll", { intervalMs: 10, fetch: routeFetch((request) => hub.pollResponse(request)), tabs: false }).listen(
    (message) => seen.push(message.action),
    () => seen.push("reset"),
  );
  await sleep(40);
  await hub.publish({ action: "first", invalidations: todos });
  await until(() => seen.length === 1, "the first message");
  stop();
  assert.deepEqual(seen, ["first"]);
});

test("polling: a server that is down is asked again, less often, and its changes arrive once it is back", async () => {
  const hub = createInvalidationHub({ log: createMemoryInvalidationLog() });
  let down = true;
  let requests = 0;
  const fetchFn = async (url) => {
    requests += 1;
    if (down) throw new TypeError("Failed to fetch");
    return hub.pollResponse(new Request(new URL(url, "http://app.test")));
  };
  const seen = [];
  const stop = subscribeToInvalidations({
    source: pollingSource("/api/invalidations", { intervalMs: 5, maxIntervalMs: 20, fetch: fetchFn, tabs: false }),
    onInvalidate: (_, message) => seen.push(message.action),
  });

  await sleep(60);
  const whileDown = requests;
  assert.ok(whileDown >= 2, "it keeps asking");
  assert.ok(whileDown < 12, `it backs off (${whileDown} requests in 60 ms at a 5 ms interval)`);

  down = false;
  await until(() => requests > whileDown + 1, "a first answer");
  await hub.publish({ action: "renameTodo", invalidations: todos });
  await until(() => seen.length === 1, "the change after the server came back");
  stop();
  assert.deepEqual(seen, ["renameTodo"]);
});

test("polling: a tab polling for itself pauses while hidden", async (t) => {
  const original = globalThis.document;
  const fakeDocument = { visibilityState: "hidden" };
  Object.defineProperty(globalThis, "document", { value: fakeDocument, configurable: true, writable: true });
  t.after(() => Object.defineProperty(globalThis, "document", { value: original, configurable: true, writable: true }));

  let requests = 0;
  const hub = createInvalidationHub({ log: createMemoryInvalidationLog() });
  const fetchFn = async (url) => {
    requests += 1;
    return hub.pollResponse(new Request(new URL(url, "http://app.test")));
  };
  const stop = subscribeToInvalidations({
    source: pollingSource("/api/invalidations", { intervalMs: 5, fetch: fetchFn, tabs: false }),
    onInvalidate: () => {},
  });
  await sleep(40);
  assert.equal(requests, 0, "no requests while hidden");
  fakeDocument.visibilityState = "visible";
  await until(() => requests > 0, "a request once visible");
  stop();
});

test("WebSocket: a client whose socket fails to send is dropped, and the others still get the message", async () => {
  const hub = createInvalidationHub();
  const received = [];
  const broken = {
    send: () => {
      throw new Error("socket is closed");
    },
    addEventListener: () => {},
  };
  const healthy = { send: (text) => received.push(JSON.parse(text)), addEventListener: () => {} };
  hub.webSocket(broken);
  hub.webSocket(healthy);

  await hub.publish({ action: "a", invalidations: todos });
  await hub.publish({ action: "b", invalidations: todos });
  assert.deepEqual(
    received.filter((frame) => frame.type === "invalidate" || frame.action).map((frame) => frame.action ?? frame.message?.action),
    ["a", "b"],
  );
});

test("WebSocket: frames the client cannot read are ignored", async () => {
  const listeners = { open: [], message: [], close: [] };
  const createWebSocket = () => ({
    addEventListener: (type, listener) => listeners[type].push(listener),
    close: () => {},
  });
  const seen = [];
  const stop = subscribeToInvalidations({
    source: webSocketSource("wss://app.test/ws", { createWebSocket }),
    onInvalidate: (_, message) => seen.push(message.action),
  });
  const deliver = (data) => listeners.message.forEach((listener) => listener({ data }));
  deliver("not json");
  deliver(JSON.stringify({ type: "something else" }));
  deliver(JSON.stringify({ type: "invalidate", message: { action: "renameTodo", invalidations: todos, id: "1" } }));
  stop();
  assert.deepEqual(seen, ["renameTodo"]);
});

test("WebSocket: a page gets what changed between its render and its connection", async () => {
  const hub = createInvalidationHub();
  const change = (action) => hub.publish({ action, invalidations: todos });
  /** Connects a page rendered at `since`; the server gets the URL as a runtime gives it. */
  const connect = (server, since, options = {}) => {
    const seen = [];
    const urls = [];
    const stop = subscribeToInvalidations({
      source: webSocketSource("wss://app.test/ws?room=1", {
        reconnectMs: 5,
        createWebSocket: (url) => {
          urls.push(url);
          const listeners = { open: [], message: [], close: [] };
          setTimeout(() => {
            const { pathname, search } = new URL(url);
            server.webSocket(
              { send: (text) => listeners.message.forEach((listener) => listener({ data: text })), addEventListener() {} },
              { url: pathname + search, ...options },
            );
          }, 1);
          const socket = { addEventListener: (type, listener) => listeners[type].push(listener), close: () => {} };
          socket.drop = () => listeners.close.forEach((listener) => listener());
          connect.last = socket;
          return socket;
        },
      }),
      since,
      onInvalidate: (_, message) => seen.push(message.action),
      onReset: () => seen.push("reset"),
    });
    return { seen, urls, stop };
  };

  const since = await hub.position();
  await change("missed");
  await change("secret");
  const page = connect(hub, since, { filter: (message) => message.action !== "secret" });
  await until(() => page.seen.length === 1, "the missed change");
  await change("live");
  assert.deepEqual(page.seen, ["missed", "live"]);
  assert.equal(new URL(page.urls[0]).searchParams.get("since"), since);

  // After a drop everything is refreshed, so the old position is not sent again.
  connect.last.drop();
  await until(() => page.urls.length === 2, "a reconnect");
  assert.equal(page.urls[1], "wss://app.test/ws?room=1");
  assert.deepEqual(page.seen, ["missed", "live", "reset"]);
  page.stop();

  // A server that does not know the position asks for a refresh; without one, nothing is replayed.
  const other = connect(createInvalidationHub(), since);
  const plain = connect(hub, undefined);
  await until(() => other.seen.length === 1, "a reset");
  assert.deepEqual(other.seen, ["reset"]);
  assert.deepEqual(plain.seen, []);
  other.stop();
  plain.stop();
});

test("Pusher and Ably: catchUpUrl delivers what the page missed, once, and Pusher's gaps after a reconnect", async () => {
  // The hub publishes to the service through its transport, and to the log.
  const channelListeners = new Set();
  let online = true;
  const hub = createInvalidationHub({
    log: createMemoryInvalidationLog(),
    transport: { publish: (message) => online && channelListeners.forEach((listener) => listener(message)), subscribe: () => () => {} },
  });
  const change = (action) => hub.publish({ action, invalidations: todos });
  let failures = 1;
  const asked = [];
  const fetch = async (url) => {
    asked.push(url);
    if (failures-- > 0) return new Response("", { status: 503 });
    return hub.pollResponse(new Request(`http://app.test${url}`));
  };

  const bound = { invalidate: new Set(), "pusher:subscription_succeeded": new Set() };
  const pusherChannel = {
    bind: (event, callback) => bound[event].add(callback),
    unbind: (event, callback) => bound[event].delete(callback),
  };
  channelListeners.add((message) => bound.invalidate.forEach((callback) => callback(message)));
  const subscribed = () => bound["pusher:subscription_succeeded"].forEach((callback) => callback({}));

  const ablyListeners = new Set();
  let attach;
  const ablyChannel = {
    subscribe: (_, listener) => (ablyListeners.add(listener), new Promise((resolve) => (attach = resolve))),
    unsubscribe: (_, listener) => ablyListeners.delete(listener),
  };
  channelListeners.add((message) => ablyListeners.forEach((listener) => listener({ data: message })));

  await change("before the render");
  const since = await hub.position();
  online = false;
  await change("missed");
  online = true;

  const seen = { pusher: [], ably: [] };
  const listen = (name, source) =>
    subscribeToInvalidations({
      source,
      since,
      onInvalidate: (_, message) => seen[name].push(message.action),
      onReset: () => seen[name].push("reset"),
    });
  const stops = [
    listen("pusher", pusherSource(pusherChannel, { catchUpUrl: "/api/invalidations", fetch })),
    listen("ably", ablySource(ablyChannel, { catchUpUrl: "/api/invalidations", fetch })),
  ];
  await sleep(5);
  assert.equal(asked.length, 0, "not before the subscription is live: what comes in between would be lost");

  attach();
  await until(() => asked.length === 1, "the first try, which fails");
  subscribed();
  await change("live"); // on the channel and in the log
  await until(() => seen.pusher.length === 2 && seen.ably.length === 2, "both changes");
  assert.deepEqual([...seen.pusher].sort(), ["live", "missed"]);
  assert.deepEqual([...seen.ably].sort(), ["live", "missed"]);

  // Pusher keeps nothing for a page that was disconnected.
  online = false;
  await change("while away");
  online = true;
  subscribed();
  await until(() => seen.pusher.length === 3, "the change made while away");
  assert.deepEqual(seen.pusher.at(-1), "while away");

  const requests = asked.length;
  stops.forEach((stop) => stop());
  subscribed();
  await sleep(10);
  assert.equal(asked.length, requests);
  assert.equal(bound.invalidate.size + bound["pusher:subscription_succeeded"].size + ablyListeners.size, 0);
});
