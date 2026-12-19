// Realtime invalidations: a mutation on one server instance refreshes the
// pages of other users, but not the page of the user who made it.
import test from "node:test";
import assert from "node:assert/strict";

import { actionFailure, createMutationEventStore, runFlow } from "../packages/mutaflow/dist/index.js";
import { defineMutation } from "../packages/mutaflow/dist/next.js";
import { createMemoryIdempotencyStore, createMutationAction } from "../packages/mutaflow/dist/next/server.js";
import { createInvalidationHub, createLocalInvalidationTransport, subscribeToInvalidations } from "../packages/mutaflow/dist/realtime.js";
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

  assert.equal(commands[0][0], "PUBLISH");
  assert.equal(commands[0][1], "app:inv");
  assert.deepEqual(received, ["m-7"]);
});
