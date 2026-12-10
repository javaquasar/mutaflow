// The Redis idempotency store. Without REDIS_URL the store runs against a
// simulated Redis; with it (CI starts a Redis service), against a real server
// through both ioredis and node-redis.
//
//   REDIS_URL=redis://localhost:6379 node --test tests/redis.test.mjs
import test, { after, describe } from "node:test";
import assert from "node:assert/strict";

import { idempotencyStoreConformance } from "../packages/testkit/dist/index.js";
import { createMemoryIdempotencyStore, withFlowContract } from "../packages/mutaflow/dist/next/server.js";
import { createRedisIdempotencyStore, createRedisRateLimiter, createRedisSagaStore } from "../packages/mutaflow/dist/redis.js";

const REDIS_URL = process.env.REDIS_URL;

/** Just enough of Redis for the store: SET [NX] [PX], GET and DEL, with expiry. */
function createFakeRedis() {
  const data = new Map();
  const live = (key) => {
    const entry = data.get(key);
    if (entry && entry.expiresAt <= Date.now()) {
      data.delete(key);
      return undefined;
    }
    return entry;
  };

  const command = async ([name, key, ...rest]) => {
    // A round trip: lets concurrent commands interleave, as they do over a socket.
    await new Promise((resolve) => setImmediate(resolve));

    switch (name) {
      case "GET":
        return live(key)?.value ?? null;
      case "DEL":
        return data.delete(key) ? 1 : 0;
      case "SET": {
        const [value, ...flags] = rest;
        if (flags.includes("NX") && live(key)) {
          return null;
        }
        const px = flags.indexOf("PX");
        data.set(key, { value, expiresAt: px >= 0 ? Date.now() + Number(flags[px + 1]) : Infinity });
        return "OK";
      }
      default:
        throw new Error(`unsupported command ${name}`);
    }
  };

  return { command, data };
}

function runConformance(label, createStore, options) {
  describe(`${label} passes the IdempotencyStore conformance checks`, () => {
    for (const check of idempotencyStoreConformance(createStore, options)) {
      test(check.name, check.run);
    }
  });
}

runConformance("the memory store", () => createMemoryIdempotencyStore());
runConformance("the Redis store (simulated Redis)", () => createRedisIdempotencyStore(createFakeRedis().command));

test("the conformance checks catch a store whose claim is not atomic", async () => {
  const fake = createFakeRedis();
  // Reads, then writes: two concurrent claims both see an empty key.
  const racy = {
    async claim(key, fingerprint, ttlMs) {
      const existing = await this.get(key);
      if (existing) return existing;
      await fake.command(["SET", key, JSON.stringify({ state: "pending", fingerprint }), "PX", String(ttlMs)]);
      return undefined;
    },
    async get(key) {
      const text = await fake.command(["GET", key]);
      return text === null ? undefined : JSON.parse(text);
    },
    async complete() {},
    async release() {},
  };
  const check = idempotencyStoreConformance(() => racy).find((c) => c.name.startsWith("claim is atomic"));

  await assert.rejects(check.run(), /exactly one claim/);
});

test("the Redis store sends SET NX PX, prefixes keys and reads buffer replies", async () => {
  const sent = [];
  const fake = createFakeRedis();
  const store = createRedisIdempotencyStore(
    async (args) => {
      sent.push(args);
      const reply = await fake.command(args);
      return typeof reply === "string" && args[0] === "GET" ? Buffer.from(reply) : reply;
    },
    { prefix: "app:" },
  );

  assert.equal(await store.claim("k", "fp", 1500.2), undefined);
  assert.deepEqual(sent[0], ["SET", "app:k", '{"state":"pending","fingerprint":"fp"}', "NX", "PX", "1501"]);
  assert.deepEqual(await store.claim("k", "other", 1000), { state: "pending", fingerprint: "fp" });
  await store.release("k");
  assert.deepEqual(sent.at(-1), ["DEL", "app:k"]);
});

test("the Redis store calls ioredis through `call` and node-redis through `sendCommand`", async () => {
  const fake = createFakeRedis();
  const viaCall = [];
  const viaSendCommand = [];
  const ioredisLike = {
    call: (name, ...args) => (viaCall.push([name, ...args]), fake.command([name, ...args])),
    // ioredis has these too; the store must not use them.
    sendCommand: () => assert.fail("sendCommand on an ioredis client"),
    command: () => assert.fail("COMMAND"),
  };
  const nodeRedisLike = {
    sendCommand: (args) => (viaSendCommand.push(args), fake.command(args)),
    command: () => assert.fail("COMMAND"),
  };

  await createRedisIdempotencyStore(ioredisLike).claim("a", "fp", 1000);
  await createRedisIdempotencyStore(nodeRedisLike).get("a");
  assert.deepEqual(viaCall[0].slice(0, 2), ["SET", "a"]);
  assert.deepEqual(viaSendCommand, [["GET", "a"]]);
  assert.throws(() => createRedisIdempotencyStore({ get: async () => null }), /ioredis or node-redis/);
});

test("the Redis store claims again when the key it lost to expires before it reads it", async () => {
  let setCalls = 0;
  const store = createRedisIdempotencyStore(async ([name]) => {
    if (name === "SET") {
      setCalls += 1;
      return setCalls === 1 ? null : "OK";
    }
    return null; // GET: the record that blocked SET is already gone.
  });

  assert.equal(await store.claim("k", "fp", 1000), undefined);
  assert.equal(setCalls, 2);
});

test("the Redis store refuses records it did not write and bad TTLs", async () => {
  const fake = createFakeRedis();
  const store = createRedisIdempotencyStore(fake.command);
  await fake.command(["SET", "plain", "hello"]);
  await fake.command(["SET", "foreign", '{"state":"other"}']);

  await assert.rejects(store.get("plain"), /cannot parse the record at plain/);
  await assert.rejects(store.get("foreign"), /does not hold a mutaflow idempotency record/);
  await assert.rejects(store.claim("k", "fp", 0), /ttlMs must be a positive number/);
  await assert.rejects(store.complete("k", { state: "done", fingerprint: "fp", result: 1 }, Number.NaN), RangeError);
});

test("the Redis store stores records with a custom serializer", async () => {
  const fake = createFakeRedis();
  const serializer = {
    stringify: (value) => Buffer.from(JSON.stringify(value)).toString("base64"),
    parse: (text) => JSON.parse(Buffer.from(text, "base64").toString()),
  };
  const store = createRedisIdempotencyStore(fake.command, { serializer });
  const record = { state: "done", fingerprint: "fp", result: { chargeId: "ch_1" } };

  await store.complete("k", record, 1000);

  assert.equal(fake.data.get("k").value, Buffer.from(JSON.stringify(record)).toString("base64"));
  assert.deepEqual(await store.get("k"), record);
});

describe("against a real Redis server", { skip: REDIS_URL ? false : "set REDIS_URL to run" }, () => {
  const clients = [];
  const prefix = `mutaflow-test:${process.pid}:${Date.now()}:`;

  after(async () => {
    for (const close of clients) {
      await close();
    }
  });

  async function ioredisStore() {
    const { Redis } = await import("ioredis");
    const client = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
    await client.connect();
    clients.push(() => client.quit());
    return createRedisIdempotencyStore(client, { prefix });
  }

  async function nodeRedisStore() {
    const { createClient } = await import("redis");
    const client = createClient({ url: REDIS_URL });
    await client.connect();
    clients.push(() => client.close?.() ?? client.quit());
    return createRedisIdempotencyStore(client, { prefix });
  }

  let io;
  let node;
  const shared = (get) => async () => get();

  test("connect", async () => {
    io = await ioredisStore();
    node = await nodeRedisStore();
  });

  test("the rate limiter counts across clients and starts a new window when it ends", async () => {
    const { Redis } = await import("ioredis");
    const { createClient } = await import("redis");
    const ioClient = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
    await ioClient.connect();
    const nodeClient = createClient({ url: REDIS_URL });
    await nodeClient.connect();
    clients.push(
      () => ioClient.quit(),
      () => nodeClient.close?.() ?? nodeClient.quit(),
    );
    const a = createRedisRateLimiter(ioClient, { prefix });
    const b = createRedisRateLimiter(nodeClient, { prefix });

    assert.equal((await a.hit("rate", 2, 300)).allowed, true);
    assert.equal((await b.hit("rate", 2, 300)).allowed, true);
    const third = await a.hit("rate", 2, 300);
    assert.equal(third.allowed, false);
    assert.ok(third.retryAfterMs > 0 && third.retryAfterMs <= 300);

    await new Promise((resolve) => setTimeout(resolve, 350));
    assert.equal((await b.hit("rate", 2, 300)).allowed, true);
  });

  test("the saga store keeps progress with a TTL", async () => {
    const { Redis } = await import("ioredis");
    const client = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
    await client.connect();
    clients.push(() => client.quit());
    const store = createRedisSagaStore(client, { prefix });
    const state = { status: "running", results: { reserve: { id: "r1" } }, compensated: [], updatedAt: 1 };

    await store.set("saga", state, 200);
    assert.deepEqual(await store.get("saga"), state);
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(await store.get("saga"), undefined);
  });

  runConformance(
    "ioredis",
    shared(() => io),
    { shortTtlMs: 200 },
  );
  runConformance(
    "node-redis",
    shared(() => node),
    { shortTtlMs: 200 },
  );

  test("a key claimed through ioredis is seen through node-redis", async () => {
    assert.equal(await io.claim("cross", "fp", 10_000), undefined);
    assert.deepEqual(await node.claim("cross", "fp", 10_000), { state: "pending", fingerprint: "fp" });
    await node.release("cross");
    assert.equal(await io.get("cross"), undefined);
  });

  test("two server instances charging the same mutation id run the handler once", async () => {
    let charges = 0;
    const charge = async (input) => {
      charges += 1;
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { orderId: input.orderId, chargeId: `ch_${charges}` };
    };
    // One action per Redis client: two instances of the app behind a load balancer.
    const options = (store) => ({ name: "charge", idempotency: { store, scope: (input) => input.userId } });
    const instanceA = withFlowContract({}, charge, {}, options(io));
    const instanceB = withFlowContract({}, charge, {}, options(node));
    const input = { userId: "u1", orderId: "o1", amount: 42 };
    const context = { mutationId: `m-${Date.now()}` };

    const results = await Promise.all([instanceA(input, context), instanceB(input, context), instanceA(input, context)]);

    assert.equal(charges, 1);
    for (const result of results) {
      assert.deepEqual(result, { orderId: "o1", chargeId: "ch_1" });
    }

    const reused = await instanceB({ ...input, amount: 1 }, context);
    assert.equal(reused.code, "idempotency_key_reused");
  });
});
