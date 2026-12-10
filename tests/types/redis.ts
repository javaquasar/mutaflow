// Type-level tests: the Redis store accepts the real ioredis and node-redis clients.
import { Redis, Cluster } from "ioredis";
import { createClient, createCluster } from "redis";
import { idempotencyStoreConformance } from "@mutaflow/testkit";
import { createMutationAction } from "mutaflow/next/server";
import { defineMutation } from "mutaflow/next";
import { createRedisIdempotencyStore, type IdempotencyStore, type RedisSerializer } from "mutaflow/redis";

declare const ioredis: Redis;
declare const ioredisCluster: Cluster;
declare const nodeRedis: ReturnType<typeof createClient>;
declare const nodeRedisCluster: ReturnType<typeof createCluster>;
declare const superjson: { stringify(value: unknown): string; parse<T = unknown>(text: string): T };

export const fromIoredis: IdempotencyStore = createRedisIdempotencyStore(ioredis);
export const fromIoredisCluster = createRedisIdempotencyStore(ioredisCluster, { prefix: "app:" });
export const fromNodeRedis = createRedisIdempotencyStore(nodeRedis);
export const fromCommand = createRedisIdempotencyStore(async (args) => nodeRedis.sendCommand(args));

const serializer: RedisSerializer = superjson;
export const withSuperjson = createRedisIdempotencyStore(ioredis, { serializer });

// The store plugs into a mutation action, and into the testkit conformance checks.
const pay = defineMutation<{ orderId: string }, { id: string }>({ name: "pay" });
export const payAction = createMutationAction(
  pay,
  async (input) => ({ id: input.orderId }),
  {},
  {
    idempotency: { store: fromIoredis },
  },
);
export const checks = idempotencyStoreConformance(() => fromNodeRedis);

// @ts-expect-error a plain object is not a Redis client
createRedisIdempotencyStore({ get: async () => null });

// @ts-expect-error node-redis cluster clients cannot send a raw command without a key
createRedisIdempotencyStore(nodeRedisCluster);
export const fromNodeRedisCluster = createRedisIdempotencyStore((args) => nodeRedisCluster.sendCommand(args[1], false, args));
