// Realtime invalidations: a mutation on one server instance refreshes the
// pages of other users, but not the page of the user who made it.
import test from "node:test";
import assert from "node:assert/strict";

import { actionFailure, createMutationEventStore, runFlow } from "../packages/mutaflow/dist/index.js";
import { defineMutation } from "../packages/mutaflow/dist/next.js";
import { createMemoryIdempotencyStore, createMutationAction } from "../packages/mutaflow/dist/next/server.js";
import {
  createInvalidationHub,
  createLocalInvalidationTransport,
  createMemoryInvalidationLog,
  pollingSource,
  subscribeToInvalidations,
} from "../packages/mutaflow/dist/realtime.js";
import { createRedisInvalidationTransport } from "../packages/mutaflow/dist/redis.js";

const renameTodo = defineMutation({
  name: "renameTodo",
  invalidate: [{ kind: "tag", value: "todos" }],
});

/** Reads SSE events from a response until `count` events of the given type arrived. */
async function readEvents(response, count, type = "invalidate") {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const events = [];
  let buffer = "";

  while (events.filter((event) => event.event === type).length < count) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let end;
    while ((end = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const event = {};
      for (const line of block.split("\n")) {
        const colon = line.indexOf(":");
        if (colon <= 0) continue;
        event[line.slice(0, colon)] = line.slice(colon + 1).trimStart();
      }
      if (event.event) events.push(event);
    }
  }

  await reader.cancel();
  return events;
}

/** Reads the position a new stream starts at: the first `id` line without an event. */
async function readPosition(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Error("the stream ended without a position");
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split("\n\n").slice(0, -1);
    const position = blocks.find((block) => block.startsWith("id: ") && !block.includes("\nevent:"));
    if (position) {
      await reader.cancel();
      return position.slice("id: ".length);
    }
  }
}

/** A fake EventSource that the test feeds. */
function fakeEventSource() {
  const listeners = {};
  const source = {
    closed: false,
    url: undefined,
    addEventListener: (type, listener) => {
      (listeners[type] ??= []).push(listener);
    },
    close: () => {
      source.closed = true;
    },
    emit: (type, data) => {
      for (const listener of listeners[type] ?? []) listener({ data: JSON.stringify(data) });
    },
  };
  return source;
}

test("a successful mutation broadcasts its invalidations with its mutation id; a replayed retry does not again", async () => {
  const hub = createInvalidationHub();
  const seen = [];
  hub.subscribe((message) => seen.push(message));
  const action = createMutationAction(
    renameTodo,
    async (input) => ({ id: input.id }),
    { revalidateTag: () => {} },
    {
      idempotency: { store: createMemoryIdempotencyStore() },
      broadcast: hub.publish,
    },
  );

  await action({ id: "t1" }, { mutationId: "m-1" });
  await action({ id: "t1" }, { mutationId: "m-1" });

  assert.equal(seen.length, 1);
  assert.equal(seen[0].action, "renameTodo");
  assert.equal(seen[0].mutationId, "m-1");
  assert.deepEqual(seen[0].invalidations, [{ kind: "tag", value: "todos" }]);
  assert.equal(typeof seen[0].id, "string");
  assert.equal(typeof seen[0].at, "number");
});

test("a failure broadcasts the tags of invalidateOnFailure, unless the call was refused", async () => {
  const sent = [];
  const buy = defineMutation({
    name: "buy",
    invalidates: [{ kind: "tag", value: "orders" }],
    invalidateOnFailure: [{ kind: "tag", value: "stock" }],
  });
  const action = createMutationAction(
    buy,
    async () => actionFailure({ code: "saga_failed" }),
    { revalidateTag: () => {} },
    {
      authorize: (input) => !input.refused,
      broadcast: (message) => sent.push(message),
    },
  );

  assert.equal((await action({}, { mutationId: "m1" })).code, "saga_failed");
  assert.equal((await action({ refused: true }, { mutationId: "m2" })).code, "forbidden");
  assert.deepEqual(sent, [{ action: "buy", invalidations: [{ kind: "tag", value: "stock" }], mutationId: "m1" }]);
});

test("failures broadcast nothing, and a broadcast that throws does not change the answer", async () => {
  const sent = [];
  const errors = [];
  const original = console.error;
  console.error = (...args) => errors.push(args[0]);
  const failing = createMutationAction(
    renameTodo,
    async () => actionFailure({ code: "not_found" }),
    {},
    {
      broadcast: (message) => sent.push(message),
    },
  );
  const throwing = createMutationAction(
    renameTodo,
    async () => "ok",
    {},
    {
      broadcast: () => {
        throw new Error("redis down");
      },
    },
  );

  try {
    await failing({ id: "x" });
    assert.equal(await throwing({ id: "x" }), "ok");
  } finally {
    console.error = original;
  }

  assert.deepEqual(sent, []);
  assert.match(errors[0], /broadcast failed/);
});

test("the SSE response streams invalidations, filtered per client", async () => {
  const hub = createInvalidationHub();
  const controller = new AbortController();
  const response = hub.sseResponse(new Request("http://app.test/api/invalidations", { signal: controller.signal }), {
    filter: (message) => message.invalidations.every((entry) => entry.value !== "secret"),
  });

  assert.equal(response.headers.get("content-type"), "text/event-stream; charset=utf-8");
  const reading = readEvents(response, 2);
  await hub.publish({ action: "a", invalidations: [{ kind: "tag", value: "todos" }], mutationId: "m-1" });
  await hub.publish({ action: "b", invalidations: [{ kind: "tag", value: "secret" }] });
  await hub.publish({ action: "c", invalidations: [{ kind: "path", value: "/todos" }] });
  const events = await reading;
  controller.abort();

  assert.deepEqual(
    events.map((event) => JSON.parse(event.data).action),
    ["a", "c"],
  );
  assert.equal(events[0].id, JSON.parse(events[0].data).id);
});

test("a client that reconnects with Last-Event-ID gets what it missed, or a reset when it is gone", async () => {
  const hub = createInvalidationHub({ replay: 2 });
  await hub.publish({ id: "e1", action: "a", invalidations: [{ kind: "tag", value: "1" }] });
  await hub.publish({ id: "e2", action: "b", invalidations: [{ kind: "tag", value: "2" }] });
  await hub.publish({ id: "e3", action: "c", invalidations: [{ kind: "tag", value: "3" }] });

  const caughtUp = await readEvents(hub.sseResponse(new Request("http://app.test/", { headers: { "last-event-id": "e2" } })), 1);
  // e1 was dropped from the buffer, but what came after it is all still kept.
  const fromDropped = await readEvents(hub.sseResponse(new Request("http://app.test/", { headers: { "last-event-id": "e1" } })), 2);
  const reset = await readEvents(hub.sseResponse(new Request("http://app.test/", { headers: { "last-event-id": "e0" } })), 1, "reset");

  assert.deepEqual(
    caughtUp.map((event) => event.id),
    ["e3"],
  );
  assert.deepEqual(
    fromDropped.map((event) => event.id),
    ["e2", "e3"],
  );
  assert.equal(reset.at(-1).event, "reset");
});

test("a client that received nothing before it dropped gets what was published while it was down", async () => {
  const hub = createInvalidationHub({ replay: 2 });
  // A new stream starts with its position, though nothing was published yet.
  const position = await readPosition(hub.sseResponse(new Request("http://app.test/")));
  await hub.publish({ id: "e1", action: "a", invalidations: [{ kind: "tag", value: "1" }] });

  const missed = await readEvents(hub.sseResponse(new Request("http://app.test/", { headers: { "last-event-id": position } })), 1);
  assert.deepEqual(
    missed.map((event) => event.id),
    ["e1"],
  );

  // A stream that started after e1 starts at e1.
  assert.equal(await readPosition(hub.sseResponse(new Request("http://app.test/"))), "e1");

  // More was published than the buffer keeps: the old position gets a reset.
  await hub.publish({ id: "e2", action: "b", invalidations: [{ kind: "tag", value: "2" }] });
  await hub.publish({ id: "e3", action: "c", invalidations: [{ kind: "tag", value: "3" }] });
  const reset = await readEvents(hub.sseResponse(new Request("http://app.test/", { headers: { "last-event-id": position } })), 1, "reset");
  assert.equal(reset.at(-1).event, "reset");
});

test("a position from before a transport gap gets a reset", async () => {
  let gap;
  const local = createLocalInvalidationTransport();
  const hub = createInvalidationHub({
    transport: {
      publish: local.publish,
      subscribe: (listener, onGap) => {
        gap = onGap;
        return local.subscribe(listener);
      },
    },
  });
  const position = await readPosition(hub.sseResponse(new Request("http://app.test/")));
  gap();
  await hub.publish({ id: "e1", action: "a", invalidations: [{ kind: "tag", value: "1" }] });

  const reset = await readEvents(hub.sseResponse(new Request("http://app.test/", { headers: { "last-event-id": position } })), 1, "reset");
  assert.equal(reset.at(-1).event, "reset");
});

test("the browser skips its own mutations and refreshes for others'", async () => {
  const events = createMutationEventStore();
  const flow = renameTodo.client(async (input) => ({ id: input.id }));
  await runFlow(flow, { id: "t1" }, { events, mutationId: "mine" });

  const source = fakeEventSource();
  const refreshed = [];
  const resets = [];
  const stop = subscribeToInvalidations({
    url: "/api/invalidations",
    events,
    createEventSource: (url) => {
      source.url = url;
      return source;
    },
    onInvalidate: (invalidations, message) => refreshed.push([message.mutationId, invalidations[0].value]),
    onReset: () => resets.push(true),
  });

  source.emit("invalidate", { id: "1", action: "renameTodo", mutationId: "mine", invalidations: [{ kind: "tag", value: "todos" }], at: 1 });
  source.emit("invalidate", {
    id: "2",
    action: "renameTodo",
    mutationId: "theirs",
    invalidations: [{ kind: "tag", value: "todos" }],
    at: 2,
  });
  source.emit("invalidate", { id: "3", action: "x", invalidations: [{ kind: "path", value: "/" }], at: 3 });
  source.emit("reset", {});
  stop();

  assert.equal(source.url, "/api/invalidations");
  assert.deepEqual(refreshed, [
    ["theirs", "todos"],
    [undefined, "/"],
  ]);
  assert.deepEqual(resets, [true]);
  assert.equal(source.closed, true);
});

test("two server instances share invalidations over one transport", async () => {
  const transport = createLocalInvalidationTransport();
  const first = createInvalidationHub({ transport });
  const second = createInvalidationHub({ transport });
  const received = [];
  second.subscribe((message) => received.push(message.action));

  await first.publish({ action: "renameTodo", invalidations: [{ kind: "tag", value: "todos" }] });
  await first.publish({ action: "nothing", invalidations: [] });
  first.close();
  second.close();
  await first.publish({ action: "after close", invalidations: [{ kind: "tag", value: "todos" }] });

  assert.deepEqual(received, ["renameTodo"]);
});

test("the Redis transport publishes to a channel and ignores what it cannot read", async () => {
  const commands = [];
  const subscribers = new Map();
  const redis = async (args) => {
    commands.push(args);
    for (const listener of subscribers.get(args[1]) ?? []) listener(args[2]);
    return 1;
  };
  const subscribe = (channel, listener) => {
    subscribers.set(channel, [...(subscribers.get(channel) ?? []), listener]);
    return () =>
      subscribers.set(
        channel,
        subscribers.get(channel).filter((item) => item !== listener),
      );
  };
  const hubA = createInvalidationHub({ transport: createRedisInvalidationTransport(redis, subscribe, { channel: "app:inv" }) });
  const hubB = createInvalidationHub({ transport: createRedisInvalidationTransport(redis, subscribe, { channel: "app:inv" }) });
  const received = [];
  hubB.subscribe((message) => received.push(message.mutationId));

  await hubA.publish({ action: "renameTodo", invalidations: [{ kind: "tag", value: "todos" }], mutationId: "m-7" });
  for (const listener of subscribers.get("app:inv")) {
    listener("not json");
    listener('{"id":1}');
  }

  assert.ok(commands.every(([command, channel]) => command === "PUBLISH" && channel === "app:inv"));
  assert.deepEqual(received, ["m-7"]);
  hubA.close();
  hubB.close();
});

test("the Redis transport reports a gap only once the subscription is live", async () => {
  // A subscription that takes effect later, as SUBSCRIBE over a network does.
  let live;
  let gapFromClient;
  const redis = async ([, , text]) => live?.(text);
  const events = [];
  const subscribeLater = (_channel, listener, onGap) => {
    gapFromClient = onGap;
    setTimeout(() => (live = listener), 60);
    return () => (live = undefined);
  };
  const stop = createRedisInvalidationTransport(redis, subscribeLater).subscribe(
    (message) => events.push(message.id),
    () => events.push(live ? "gap" : "gap too early"),
  );
  const until = async (count) => {
    for (let i = 0; i < 200 && events.length < count; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  };

  await until(1);
  assert.deepEqual(events, ["gap"]);

  // The connection is back, but not subscribed again yet; the first message proves that it is.
  const listener = live;
  live = undefined;
  gapFromClient();
  assert.equal(events.length, 1);
  live = listener;
  await redis(["PUBLISH", "", JSON.stringify({ id: "m1", action: "a", invalidations: [], at: 1 })]);
  assert.deepEqual(events, ["gap", "gap", "m1"]);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(events.length, 3, "one gap per drop");

  // Nothing comes after stop.
  live = undefined;
  gapFromClient();
  stop();
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(events.length, 3);
});

test("a change made after the page was rendered and before its stream connected is delivered", async () => {
  const hub = createInvalidationHub();
  const change = (mutationId) => hub.publish({ action: "rename", invalidations: [{ kind: "tag", value: "todos" }], mutationId });
  /** What the browser of a page rendered at `since` gets when it connects. */
  const connect = async (server, since) => {
    const urls = [];
    const stop = subscribeToInvalidations({
      url: "/live?team=1",
      since,
      onInvalidate: () => {},
      createEventSource: (url) => (urls.push(url), { addEventListener: () => {}, close: () => {} }),
    });
    stop();
    const controller = new AbortController();
    const response = server.sseResponse(new Request(`http://app.test${urls[0]}`, { signal: controller.signal }));
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    const text = await response.text();
    return { ids: [...text.matchAll(/"mutationId":"(\w+)"/g)].map((match) => match[1]), reset: text.includes("event: reset") };
  };

  const first = await hub.position();
  assert.deepEqual(await connect(hub, first), { ids: [], reset: false });
  await change("m1");
  assert.deepEqual(await connect(hub, first), { ids: ["m1"], reset: false });
  const second = await hub.position();
  await change("m2");
  assert.deepEqual(await connect(hub, second), { ids: ["m2"], reset: false });
  assert.deepEqual(await connect(hub, undefined), { ids: [], reset: false });

  // Another server that has just started, or text that is not a position: refresh.
  const other = createInvalidationHub();
  assert.deepEqual(await connect(other, second), { ids: [], reset: true });
  assert.deepEqual(await connect(hub, "{"), { ids: [], reset: true });
  hub.close();
  other.close();
});

test("polling from the position of the render gets the changes since, in every tab", async () => {
  const hub = createInvalidationHub({ log: createMemoryInvalidationLog() });
  const change = (mutationId) => hub.publish({ action: "rename", invalidations: [{ kind: "tag", value: "todos" }], mutationId });
  let held = Promise.resolve();
  const locks = { request: (_name, _options, work) => (held = held.then(work)) }; // one tab at a time
  const channels = new Set();
  const createChannel = () => {
    const channel = {
      listeners: [],
      postMessage: (data) => channels.forEach((to) => to !== channel && to.listeners.forEach((l) => l({ data }))),
    };
    channel.addEventListener = (_type, listener) => channel.listeners.push(listener);
    channel.close = () => channels.delete(channel);
    channels.add(channel);
    return channel;
  };
  const openTab = (since) => {
    const seen = [];
    const source = pollingSource("/poll", {
      intervalMs: 10,
      tabs: { locks, createChannel },
      fetch: (url) => hub.pollResponse(new Request(`http://app.test${url}`)),
    });
    return { seen, stop: subscribeToInvalidations({ source, since, onInvalidate: (_tags, message) => seen.push(message.mutationId) }) };
  };

  await change("m0");
  const since = await hub.position();
  await change("m1");
  const one = openTab(since);
  await new Promise((resolve) => setTimeout(resolve, 40));
  // The second tab opens late, when the first one has polled past m1.
  const two = openTab(since);
  await new Promise((resolve) => setTimeout(resolve, 40));
  await change("m2");
  await new Promise((resolve) => setTimeout(resolve, 60));

  assert.deepEqual(one.seen, ["m1", "m2"]);
  assert.deepEqual(two.seen, ["m1", "m2"]);
  one.stop();
  two.stop();
  hub.close();
});
