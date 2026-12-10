// End-to-end against a real Redis: two "server instances", one on ioredis and
// one on node-redis, share one Redis the way two app servers behind a load
// balancer do. Each test goes through the public API, from a client flow or
// an HTTP request to Redis and back.
//
//   REDIS_URL=redis://localhost:6379 node --test tests/redis-integration.test.mjs
//
// Skipped without REDIS_URL; CI runs it against Redis 6.2, Redis 8 and Valkey.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";

import { actionFailure, createFlow, runFlow } from "../packages/mutaflow/dist/index.js";
import { createHttpAction, createMutationHandler } from "../packages/mutaflow/dist/http.js";
import { defineMutation } from "../packages/mutaflow/dist/next.js";
import { createMutationAction } from "../packages/mutaflow/dist/next/server.js";
import { createInvalidationHub } from "../packages/mutaflow/dist/realtime.js";
import {
  createRedisIdempotencyStore,
  createRedisInvalidationTransport,
  createRedisRateLimiter,
  createRedisSagaStore,
} from "../packages/mutaflow/dist/redis.js";
import { createSagaRunner, defineSaga } from "../packages/mutaflow/dist/saga.js";

const REDIS_URL = process.env.REDIS_URL;
const run = `${process.pid}-${Date.now()}`;
const prefix = `mutaflow-it:${run}:`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Reads SSE events of a type from a streaming response until `count` arrived, or fails after `timeoutMs`. */
async function readEvents(response, count, { type = "invalidate", timeoutMs = 5000 } = {}) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const events = [];
  let buffer = "";
  const timer = setTimeout(() => reader.cancel(), timeoutMs);

  try {
    while (events.length < count) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let end;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = Object.fromEntries(
          block
            .split("\n")
            .filter((line) => /^[a-z]+:/.test(line))
            .map((line) => {
              const colon = line.indexOf(":");
              return [line.slice(0, colon), line.slice(colon + 1).trimStart()];
            }),
        );
        if (event.event === type) events.push(event);
      }
    }
  } finally {
    clearTimeout(timer);
    await reader.cancel().catch(() => {});
  }

  return events;
}

describe("Redis integration: two server instances", { skip: REDIS_URL ? false : "set REDIS_URL to run" }, () => {
  const closers = [];
  let io; // instance A: ioredis
  let node; // instance B: node-redis
  let ioSubscriber;
  let nodeSubscriber;

  before(async () => {
    const { Redis } = await import("ioredis");
    const { createClient } = await import("redis");

    io = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
    ioSubscriber = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
    await io.connect();
    await ioSubscriber.connect();
    node = createClient({ url: REDIS_URL });
    await node.connect();
    nodeSubscriber = node.duplicate();
    await nodeSubscriber.connect();

    closers.push(
      () => io.quit(),
      () => ioSubscriber.quit(),
      () => node.close?.() ?? node.quit(),
      () => nodeSubscriber.close?.() ?? nodeSubscriber.quit(),
    );
  });

  after(async () => {
    // Keys of this run expire on their own; delete what is left to keep the server clean.
    const keys = await io.keys(`${prefix}*`);
    if (keys.length > 0) await io.del(...keys);
    for (const close of closers) await close();
  });

  test("a retry after a lost HTTP response lands on the other instance and gets the stored answer", async () => {
    let saved = 0;
    const renameTodo = defineMutation({ name: "renameTodo" });
    const handler = async (input) => {
      saved += 1;
      return { id: input.id, title: input.title, version: saved };
    };
    const instanceA = createMutationHandler(renameTodo, handler, { idempotency: { store: createRedisIdempotencyStore(io, { prefix }) } });
    const instanceB = createMutationHandler(renameTodo, handler, { idempotency: { store: createRedisIdempotencyStore(node, { prefix }) } });

    // A load balancer: the first request goes to A, whose response is lost; the retry goes to B.
    let request = 0;
    const balancer = async (url, init) => {
      request += 1;
      if (request === 1) {
        await instanceA(new Request(`http://app.test${url}`, init));
        throw new TypeError("fetch failed: the connection was reset");
      }
      return instanceB(new Request(`http://app.test${url}`, init));
    };
    const flow = createFlow({ name: "renameTodo", action: createHttpAction("/api/todos/rename", { fetch: balancer }) });

    const result = await runFlow(flow, { id: "t1", title: "Oat milk" }, { retries: 1, mutationId: `rename-${run}` });

    assert.equal(result.status, "success");
    assert.equal(result.attempts, 2);
    assert.equal(saved, 1, "the change was saved once");
    assert.deepEqual(result.data, { id: "t1", title: "Oat milk", version: 1 });
  });

  test("the rate limit is shared: the third call is refused on whichever instance it reaches", async () => {
    const sendInvite = defineMutation({ name: "sendInvite" });
    const options = (client) => ({
      rateLimit: { limiter: createRedisRateLimiter(client, { prefix }), limit: 2, windowMs: 60_000, key: () => `user-${run}` },
    });
    const instanceA = createMutationHandler(sendInvite, async () => ({ sent: true }), options(io));
    const instanceB = createMutationHandler(sendInvite, async () => ({ sent: true }), options(node));
    const post = (instance) =>
      instance(
        new Request("http://app.test/api/invite", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ input: { email: "ann@example.com" } }),
        }),
      );

    assert.equal((await post(instanceA)).status, 200);
    assert.equal((await post(instanceB)).status, 200);
    const limited = await post(instanceA);
    const body = await limited.json();

    assert.equal(limited.status, 429);
    assert.equal(body.failure.code, "rate_limited");
    assert.ok(Number(limited.headers.get("retry-after")) >= 59);
    assert.equal((await post(instanceB)).status, 429);
  });

  test("a saga interrupted on one instance goes on from its last step on the other", async () => {
    const log = [];
    const checkout = defineSaga({
      name: "checkout",
      steps: [
        {
          name: "reserve",
          run: async () => {
            log.push("reserve");
            return { reservation: "r1" };
          },
          compensate: async () => {
            log.push("release");
          },
        },
        {
          name: "charge",
          run: async () => {
            log.push("charge");
            return { chargeId: "ch_1" };
          },
          compensate: async () => {
            log.push("refund");
          },
        },
        {
          name: "confirm",
          run: async ({ results }) => {
            log.push("confirm");
            return { orderId: "o1", chargeId: results.charge.chargeId };
          },
        },
      ],
    });
    const storeA = createRedisSagaStore(io, { prefix });
    let saves = 0;
    // Instance A dies right after it saved the charge.
    const dying = {
      get: storeA.get,
      set: async (key, state, ttl) => {
        await storeA.set(key, state, ttl);
        saves += 1;
        if (saves === 2) throw new Error("SIGKILL");
      },
    };
    const mutationId = `checkout-${run}`;

    await assert.rejects(createSagaRunner(checkout, { store: dying })({ sku: "book" }, { mutationId }), /SIGKILL/);

    const onB = createSagaRunner(checkout, { store: createRedisSagaStore(node, { prefix }) });
    const result = await onB({ sku: "book" }, { mutationId });

    assert.deepEqual(result, { orderId: "o1", chargeId: "ch_1" });
    assert.deepEqual(log, ["reserve", "charge", "confirm"], "the card was charged once");
    assert.deepEqual(
      (await onB.status(mutationId)).steps.map((step) => step.state),
      ["done", "done", "done"],
    );
  });

  test("a failed saga step is compensated, and a retry on the other instance returns the same failure", async () => {
    const log = [];
    const saga = defineSaga({
      name: "transfer",
      steps: [
        {
          name: "debit",
          run: async () => {
            log.push("debit");
            return "d1";
          },
          compensate: async () => {
            log.push("credit back");
          },
        },
        { name: "credit", run: async () => actionFailure({ code: "account_closed" }) },
      ],
    });
    const mutationId = `transfer-${run}`;

    const first = await createSagaRunner(saga, { store: createRedisSagaStore(io, { prefix }) })({}, { mutationId });
    const retry = await createSagaRunner(saga, { store: createRedisSagaStore(node, { prefix }) })({}, { mutationId });

    assert.equal(first.code, "account_closed");
    assert.deepEqual(retry, first);
    assert.deepEqual(log, ["debit", "credit back"]);
  });

  describe("realtime over Redis pub/sub", () => {
    const channel = `mutaflow-it:${run}:invalidations`;
    const ready = [];

    // The two subscribers of the README: ioredis with a "message" listener, node-redis with a listener per channel.
    const ioSubscribe = (name, listener) => {
      const onMessage = (from, text) => {
        if (from === name) listener(text);
      };
      ioSubscriber.on("message", onMessage);
      ready.push(ioSubscriber.subscribe(name));
      return () => {
        ioSubscriber.off("message", onMessage);
        void ioSubscriber.unsubscribe(name);
      };
    };
    const nodeSubscribe = (name, listener) => {
      ready.push(nodeSubscriber.subscribe(name, listener));
      return () => void nodeSubscriber.unsubscribe(name, listener);
    };

    let hubA;
    let hubB;

    before(async () => {
      hubA = createInvalidationHub({ transport: createRedisInvalidationTransport(io, ioSubscribe, { channel }) });
      hubB = createInvalidationHub({ transport: createRedisInvalidationTransport(node, nodeSubscribe, { channel }) });
      // SUBSCRIBE is acknowledged before anything is published.
      await Promise.all(ready);
    });

    after(() => {
      hubA?.close();
      hubB?.close();
    });

    test("a mutation on instance A reaches a browser streaming from instance B, with its mutation id", async () => {
      const renameTodo = defineMutation({ name: "renameTodo", invalidate: [{ kind: "tag", value: "todos" }] });
      const action = createMutationAction(
        renameTodo,
        async (input) => ({ id: input.id }),
        { revalidateTag: () => {} },
        {
          idempotency: { store: createRedisIdempotencyStore(io, { prefix }) },
          broadcast: hubA.publish,
        },
      );
      const controller = new AbortController();
      const stream = hubB.sseResponse(new Request("http://app.test/api/invalidations", { signal: controller.signal }));
      const reading = readEvents(stream, 1);
      const mutationId = `rt-${run}`;

      await action({ id: "t1" }, { mutationId });
      await action({ id: "t1" }, { mutationId }); // a replayed retry: not broadcast again
      const [event] = await reading;
      controller.abort();

      const message = JSON.parse(event.data);
      assert.equal(message.action, "renameTodo");
      assert.equal(message.mutationId, mutationId);
      assert.deepEqual(message.invalidations, [{ kind: "tag", value: "todos" }]);
      assert.equal(event.id, message.id);
    });

    test("messages go both ways, each instance gets each message once, and a reconnect replays what it missed", async () => {
      const seenA = [];
      const seenB = [];
      const stopA = hubA.subscribe((message) => seenA.push(message.action));
      const stopB = hubB.subscribe((message) => seenB.push(message.action));

      await hubA.publish({ id: `a-${run}`, action: "fromA", invalidations: [{ kind: "tag", value: "a" }] });
      await hubB.publish({ id: `b-${run}`, action: "fromB", invalidations: [{ kind: "tag", value: "b" }] });
      for (let wait = 0; wait < 50 && (seenA.length < 2 || seenB.length < 2); wait += 1) await sleep(20);
      stopA();
      stopB();

      assert.deepEqual(seenA, ["fromA", "fromB"]);
      assert.deepEqual(seenB, ["fromA", "fromB"]);

      // A browser that was on instance A until message a, and reconnects to instance B.
      const missed = await readEvents(
        hubB.sseResponse(new Request("http://app.test/api/invalidations", { headers: { "last-event-id": `a-${run}` } })),
        1,
      );
      assert.deepEqual(
        missed.map((event) => event.id),
        [`b-${run}`],
      );
    });
  });
});
