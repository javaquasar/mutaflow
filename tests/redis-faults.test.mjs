// Server actions on Redis when the network misbehaves: Redis restarting
// before or during a call, a slow network, the same request delivered many
// times, and a pub/sub connection that drops. The clients (ioredis and
// node-redis) talk to Redis through a proxy that can cut every connection or
// slow it down.
//
// Without REDIS_URL the proxy leads to a tiny Redis in this process
// (tests/helpers/mini-redis.mjs); CI runs the file against Redis 6.2, Redis 8
// and Valkey:
//
//   REDIS_URL=redis://localhost:6379 node --test tests/redis-faults.test.mjs
import { after, afterEach, before, describe, test } from "node:test";
import assert from "node:assert/strict";

import { actionFailure, isActionFailure } from "../packages/mutaflow/dist/index.js";
import { defineMutation } from "../packages/mutaflow/dist/next.js";
import { createMutationAction } from "../packages/mutaflow/dist/next/server.js";
import { createInvalidationHub } from "../packages/mutaflow/dist/realtime.js";
import { createRedisIdempotencyStore, createRedisInvalidationTransport, createRedisRateLimiter } from "../packages/mutaflow/dist/redis.js";
import { startFlakyProxy } from "./helpers/flaky-proxy.mjs";
import { startMiniRedis } from "./helpers/mini-redis.mjs";

const run = `${process.pid}-${Date.now()}`;
const prefix = `mutaflow-faults:${run}:`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cache = { revalidateTag: () => {}, revalidatePath: () => {} };

async function until(condition, what, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

/** Collects what the code under test logs with console.error, instead of printing it. */
function captureErrors() {
  const original = console.error;
  const lines = [];
  console.error = (...args) => lines.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(" "));
  return {
    lines,
    restore: () => {
      console.error = original;
    },
  };
}

describe("Redis faults: restarts, slow networks and redelivery", () => {
  let redis; // the mini Redis, without REDIS_URL
  let proxy;
  let io; // ioredis, through the proxy
  let node; // node-redis, through the proxy
  let direct; // ioredis, straight to Redis: for checks the faults must not touch
  let ioSubscriber;
  let nodeSubscriber;
  const closers = [];

  const ready = () =>
    until(
      () => io.status === "ready" && node.isReady && ioSubscriber.status === "ready" && nodeSubscriber.isReady,
      "the clients to reconnect",
    );

  before(async () => {
    const { Redis } = await import("ioredis");
    const { createClient } = await import("redis");
    let url = process.env.REDIS_URL;

    if (!url) {
      redis = await startMiniRedis();
      url = redis.url;
    }

    proxy = await startFlakyProxy(url);
    // Commands fail at once while the connection is down, instead of waiting
    // in a queue: what a server action needs, so that it answers.
    const ioOptions = { maxRetriesPerRequest: 0, enableOfflineQueue: false, retryStrategy: () => 20, lazyConnect: true };
    io = new Redis(proxy.url, ioOptions);
    ioSubscriber = new Redis(proxy.url, { ...ioOptions, enableOfflineQueue: true });
    direct = new Redis(url, { lazyConnect: true });
    const nodeOptions = { url: proxy.url, disableOfflineQueue: true, socket: { reconnectStrategy: () => 20 } };
    node = createClient(nodeOptions);
    nodeSubscriber = createClient({ ...nodeOptions, disableOfflineQueue: false });

    for (const client of [io, ioSubscriber, direct, node, nodeSubscriber]) client.on("error", () => {});
    await Promise.all([io.connect(), ioSubscriber.connect(), direct.connect(), node.connect(), nodeSubscriber.connect()]);

    closers.push(
      () => io.disconnect(),
      () => ioSubscriber.disconnect(),
      () => direct.quit(),
      () => node.destroy?.() ?? node.disconnect(),
      () => nodeSubscriber.destroy?.() ?? nodeSubscriber.disconnect(),
      () => proxy.close(),
    );
  });

  afterEach(async () => {
    proxy.setLatency(0);
    proxy.restore();
    await ready();
  });

  after(async () => {
    const keys = await direct.keys(`${prefix}*`);
    if (keys.length > 0) await direct.del(...keys);
    for (const close of closers) await close();
    await redis?.close();
  });

  /** A server action whose handler counts its runs; `during` runs inside the handler. */
  function chargeAction(name, { client = io, during, fail, pendingTtlMs = 300, waitMs = 100 } = {}) {
    const calls = { count: 0 };
    const mutation = defineMutation({ name });
    const action = createMutationAction(
      mutation,
      async (input) => {
        calls.count += 1;
        await during?.();
        if (fail) return fail();
        return { orderId: input.orderId, charge: `ch_${calls.count}` };
      },
      cache,
      { idempotency: { store: createRedisIdempotencyStore(client, { prefix }), pendingTtlMs, waitMs } },
    );
    return { action, calls };
  }

  test("Redis down before the call: the call fails without running the handler; the retry once Redis is back runs it once", async () => {
    const { action, calls } = chargeAction(`charge-down-${run}`);
    const context = { mutationId: "m1" };

    proxy.cut();
    await assert.rejects(action({ orderId: "o1" }, context));
    assert.equal(calls.count, 0, "nothing ran without the idempotency store");

    proxy.restore();
    await ready();
    assert.deepEqual(await action({ orderId: "o1" }, context), { orderId: "o1", charge: "ch_1" });
    assert.deepEqual(await action({ orderId: "o1" }, context), { orderId: "o1", charge: "ch_1" }, "a later retry is answered from Redis");
    assert.equal(calls.count, 1);
  });

  test("Redis lost while the handler runs: the change is reported as made, and the id stays claimed for pendingTtlMs, not 24 hours", async () => {
    const errors = captureErrors();
    let cut = false;
    const { action, calls } = chargeAction(`charge-mid-${run}`, {
      during: () => {
        if (!cut) proxy.cut();
        cut = true;
      },
    });
    const context = { mutationId: "m2" };

    try {
      // The result could not be stored; the change was made all the same, and
      // the caller hears so. Throwing would make the client roll back a change
      // that happened, and retry it.
      assert.deepEqual(await action({ orderId: "o2" }, context), { orderId: "o2", charge: "ch_1" });
    } finally {
      errors.restore();
    }
    assert.match(errors.lines.join("\n"), /could not store the result/);

    proxy.restore();
    await ready();
    const key = `${prefix}mutaflow:charge-mid-${run}:m2`;
    assert.equal(JSON.parse(await direct.get(key)).state, "pending", "the claim is still in Redis");
    const pttl = await direct.pttl(key);
    assert.ok(pttl > 0 && pttl <= 300, `the claim expires after pendingTtlMs, got ${pttl} ms`);

    const early = await action({ orderId: "o2" }, context);
    assert.ok(isActionFailure(early));
    assert.equal(early.code, "mutation_in_progress");

    // Once the claim expires, a retry runs the handler again: the store never
    // learned that the first call finished.
    await sleep(350);
    assert.deepEqual(await action({ orderId: "o2" }, context), { orderId: "o2", charge: "ch_2" });
    assert.equal(calls.count, 2);
  });

  test("Redis lost while a failing handler runs: the caller gets the handler's failure, not Redis's error", async () => {
    const errors = captureErrors();
    const declined = chargeAction(`charge-declined-${run}`, {
      during: () => proxy.cut(),
      fail: () => actionFailure({ code: "card_declined", message: "The card was declined." }),
    });
    const thrown = chargeAction(`charge-thrown-${run}`, {
      during: () => proxy.cut(),
      fail: () => {
        throw new Error("payment provider timed out");
      },
    });

    try {
      const result = await declined.action({ orderId: "o3" }, { mutationId: "m3" });
      assert.ok(isActionFailure(result));
      assert.equal(result.code, "card_declined");

      proxy.restore();
      await ready();
      await assert.rejects(thrown.action({ orderId: "o4" }, { mutationId: "m4" }), /payment provider timed out/);
    } finally {
      errors.restore();
    }
    assert.equal(errors.lines.filter((line) => line.includes("could not free")).length, 2);
  });

  test("a server that dies mid-call: retries are refused until the claim expires, then one of them runs", async () => {
    const name = `charge-crash-${run}`;
    // The first server claims the id and never finishes.
    const crashed = chargeAction(name, { during: () => new Promise(() => {}) });
    void crashed.action({ orderId: "o5" }, { mutationId: "m5" });
    await until(() => crashed.calls.count === 1, "the first server to start");

    const { action, calls } = chargeAction(name, { client: node });
    const refused = await action({ orderId: "o5" }, { mutationId: "m5" });
    assert.equal(refused.code, "mutation_in_progress");
    assert.equal(calls.count, 0);

    await sleep(350);
    const retries = await Promise.all([1, 2, 3].map(() => action({ orderId: "o5" }, { mutationId: "m5" })));
    assert.equal(calls.count, 1, "of the concurrent retries, one ran the handler");
    for (const result of retries) assert.deepEqual(result, { orderId: "o5", charge: "ch_1" });
  });

  test("a slow network: the same request delivered many times, to two instances, runs the handler once", async () => {
    proxy.setLatency(40);
    const name = `charge-slow-${run}`;
    const a = chargeAction(name, { client: io, waitMs: 5000 });
    const b = chargeAction(name, { client: node, waitMs: 5000 });
    const instances = [a, b];

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) => {
        const instance = instances[index % 2];
        return sleep(index * 15).then(() => instance.action({ orderId: "o6" }, { mutationId: "m6" }));
      }),
    );

    assert.equal(a.calls.count + b.calls.count, 1);
    for (const result of results) assert.deepEqual(result, results[0]);
  });

  test("the rate limit with Redis down refuses to run the handler", async () => {
    let calls = 0;
    const action = createMutationAction(
      defineMutation({ name: `invite-${run}` }),
      async () => {
        calls += 1;
        return { sent: true };
      },
      cache,
      { rateLimit: { limiter: createRedisRateLimiter(io, { prefix }), limit: 5, windowMs: 60_000, key: () => "u1" } },
    );

    proxy.cut();
    await assert.rejects(action({}));
    assert.equal(calls, 0);

    proxy.restore();
    await ready();
    assert.deepEqual(await action({}), { sent: true });
  });

  describe("pub/sub", () => {
    const channel = `mutaflow-faults:${run}:invalidations`;
    const subscribed = [];
    // The subscribers of RedisSubscribe's documentation, for ioredis and node-redis.
    const ioSubscribe = (name, listener, onGap) => {
      const onMessage = (from, text) => {
        if (from === name) listener(text);
      };
      let dropped = false;
      const onClose = () => {
        dropped = true;
      };
      const onReady = () => {
        if (dropped) {
          dropped = false;
          onGap();
        }
      };
      ioSubscriber.on("message", onMessage).on("close", onClose).on("ready", onReady);
      subscribed.push(ioSubscriber.subscribe(name).catch(() => {}));
      return () => {
        ioSubscriber.off("message", onMessage).off("close", onClose).off("ready", onReady);
        ioSubscriber.unsubscribe(name).catch(() => {});
      };
    };
    const nodeSubscribe = (name, listener, onGap) => {
      let dropped = false;
      const onDrop = () => {
        dropped = true;
      };
      const onReady = () => {
        if (dropped) {
          dropped = false;
          onGap();
        }
      };
      nodeSubscriber.on("reconnecting", onDrop).on("ready", onReady);
      subscribed.push(nodeSubscriber.subscribe(name, listener).catch(() => {}));
      return () => {
        nodeSubscriber.off("reconnecting", onDrop).off("ready", onReady);
        nodeSubscriber.unsubscribe(name, listener).catch(() => {});
      };
    };

    test("a dropped subscriber connection: browsers are told to refresh, and invalidations flow again after the reconnect", async () => {
      const publisher = createInvalidationHub({ transport: createRedisInvalidationTransport(direct, () => () => {}, { channel }) });
      const onIo = createInvalidationHub({ transport: createRedisInvalidationTransport(direct, ioSubscribe, { channel }) });
      const onNode = createInvalidationHub({ transport: createRedisInvalidationTransport(direct, nodeSubscribe, { channel }) });
      const seen = { io: [], node: [] };
      const stops = [
        onIo.subscribe(
          (message) => seen.io.push(message.action),
          () => seen.io.push("reset"),
        ),
        onNode.subscribe(
          (message) => seen.node.push(message.action),
          () => seen.node.push("reset"),
        ),
      ];
      await Promise.all(subscribed);

      try {
        // Once each: from here on nothing is lost.
        await until(() => seen.io.length === 1 && seen.node.length === 1, "the subscriptions to be live");
        assert.deepEqual(seen, { io: ["reset"], node: ["reset"] });
        seen.io.length = 0;
        seen.node.length = 0;

        await publisher.publish({ action: "before", invalidations: [{ kind: "tag", value: "todos" }] });
        await until(() => seen.io.length === 1 && seen.node.length === 1, "the first message");

        proxy.cut();
        // Redis pub/sub keeps nothing for a subscriber that is away: this one is lost.
        await publisher.publish({ action: "during", invalidations: [{ kind: "tag", value: "todos" }] });
        proxy.restore();
        await ready();
        // Both clients subscribe again on their own after a reconnect. The gap
        // is reported once that has gone through, so a message published then arrives.
        await until(() => seen.io.includes("reset") && seen.node.includes("reset"), "the gap to be reported");
        await publisher.publish({ action: "after", invalidations: [{ kind: "tag", value: "todos" }] });
        await until(() => seen.io.includes("after") && seen.node.includes("after"), "the message after the gap");

        // The message sent while it was away is lost.
        assert.deepEqual(seen, { io: ["before", "reset", "after"], node: ["before", "reset", "after"] });
      } finally {
        for (const stop of stops) stop();
        publisher.close();
        onIo.close();
        onNode.close();
      }
    });

    test("a broadcast that fails because Redis is down does not fail the mutation", async () => {
      const hub = createInvalidationHub({ transport: createRedisInvalidationTransport(io, () => () => {}, { channel }) });
      const errors = captureErrors();
      let calls = 0;
      const action = createMutationAction(
        defineMutation({ name: `rename-${run}`, invalidate: [{ kind: "tag", value: "todos" }] }),
        async (input) => {
          calls += 1;
          proxy.cut();
          return { id: input.id };
        },
        cache,
        { broadcast: hub.publish },
      );

      try {
        assert.deepEqual(await action({ id: "t1" }), { id: "t1" });
      } finally {
        errors.restore();
        hub.close();
      }
      assert.equal(calls, 1);
      assert.match(errors.lines.join("\n"), /broadcast failed/);
    });
  });
});
