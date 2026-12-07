import {
  createMutationEventStore,
  createResourceStore,
  runFlow,
  type ConsistencyPreset,
  type FlowDefinition,
  type FlowRunOptions,
  type FlowRunResult,
  type InvalidateEntry,
  type MutationEvent,
  type MutationEventStore,
  type MutationEventType,
  type ResourceKey,
  type ResourceStore,
} from "mutaflow";

export type MutaflowTestStore = {
  store: ResourceStore;
  events: MutationEventStore;
  getResource<TValue>(target: ResourceKey<TValue>): TValue | undefined;
  setResource<TValue>(target: ResourceKey<TValue>, value: TValue): TValue;
  snapshot: () => Record<string, unknown>;
  getEvents: () => MutationEvent[];
  clearEvents: () => void;
};

export type RunFlowAndCollectEventsResult<TResult> = {
  result: FlowRunResult<TResult>;
  store: ResourceStore;
  events: MutationEventStore;
  resourceSnapshot: Record<string, unknown>;
  eventList: MutationEvent[];
  eventTypes: MutationEventType[];
};

export type MutationSummary = {
  total: number;
  success: number;
  error: number;
  cancelled: number;
  retries: number;
};

export function createTestStore(initialState: Record<string, unknown> = {}): MutaflowTestStore {
  const store = createResourceStore(initialState);
  const events = createMutationEventStore();

  return {
    store,
    events,
    getResource<TValue>(target: ResourceKey<TValue>) {
      return store.get(target);
    },
    setResource<TValue>(target: ResourceKey<TValue>, value: TValue) {
      return store.set(target, value);
    },
    snapshot() {
      return store.snapshot();
    },
    getEvents() {
      return events.getEvents();
    },
    clearEvents() {
      events.clear();
    },
  };
}

export async function runFlowAndCollectEvents<TInput, TResult>(
  flow: FlowDefinition<TInput, TResult>,
  input: TInput,
  options: (FlowRunOptions & { store?: ResourceStore; events?: MutationEventStore }) | MutaflowTestStore = {},
): Promise<RunFlowAndCollectEventsResult<TResult>> {
  const testStore = isMutaflowTestStore(options) ? options : undefined;
  const store = testStore?.store ?? options.store ?? createResourceStore();
  const events = testStore?.events ?? options.events ?? createMutationEventStore();

  const result = await runFlow(flow, input, {
    ...(!testStore ? options : {}),
    store,
    events,
  });

  const eventList = events.getEvents();

  return {
    result,
    store,
    events,
    resourceSnapshot: store.snapshot(),
    eventList,
    eventTypes: eventList.map((event) => event.type),
  };
}

export const recordFlow = runFlowAndCollectEvents;

export function expectEvents(
  source: MutationEvent[] | MutationEventStore | RunFlowAndCollectEventsResult<unknown> | MutaflowTestStore,
  expectedTypes: MutationEventType[],
) {
  assertDeepEqual(readEvents(source).map((event) => event.type), expectedTypes, "Expected mutation event sequence to match.");
}

export function expectResource<TValue>(
  source: ResourceStore | RunFlowAndCollectEventsResult<unknown> | MutaflowTestStore | Record<string, unknown>,
  target: ResourceKey<TValue>,
  expected: TValue,
) {
  assertDeepEqual(readResource(source, target), expected, `Expected resource '${target}' to match.`);
}

export function expectInvalidations(
  source: RunFlowAndCollectEventsResult<unknown> | FlowRunResult<unknown>,
  expected: InvalidateEntry[],
) {
  const invalidations = isRunCollectionResult(source)
    ? source.result.invalidations ?? []
    : source.invalidations ?? [];
  assertDeepEqual(invalidations, expected, "Expected invalidations to match.");
}

export type NextCacheCall =
  | { fn: "updateTag"; value: string }
  | { fn: "revalidateTag"; value: string; profile: unknown }
  | { fn: "revalidatePath"; value: string; type?: "page" | "layout" };

export type NextCacheRecorder = {
  /** Pass these to `withFlowContract`, `createMutationAction` or `applyFlowContract` instead of `next/cache`. */
  bindings: {
    revalidateTag: (tag: string, profile: string | { expire?: number }) => void;
    updateTag?: (tag: string) => void;
    revalidatePath: (path: string, type?: "page" | "layout") => void;
  };
  /** Every call, in order. */
  calls: NextCacheCall[];
  readonly updatedTags: string[];
  readonly revalidatedTags: string[];
  readonly revalidatedPaths: string[];
  clear(): void;
};

/**
 * Fake `next/cache` functions that record what a server action invalidated,
 * so you can test the action without Next.js:
 *
 * ```ts
 * const cache = createNextCacheRecorder();
 * const action = createMutationAction(createTodo, insertTodo, cache.bindings);
 * await action({ title: "Ship" });
 * expectNextCache(cache, { updatedTags: ["todos.list"] });
 * ```
 *
 * Pass `{ updateTag: false }` to act like Next.js 15, which has no `updateTag`.
 */
export function createNextCacheRecorder(options: { updateTag?: boolean } = {}): NextCacheRecorder {
  const calls: NextCacheCall[] = [];
  const values = (fn: NextCacheCall["fn"]) => calls.filter((call) => call.fn === fn).map((call) => call.value);

  return {
    bindings: {
      revalidateTag: (tag, profile) => {
        calls.push({ fn: "revalidateTag", value: tag, profile });
      },
      ...(options.updateTag === false
        ? {}
        : { updateTag: (tag: string) => {
          calls.push({ fn: "updateTag", value: tag });
        } }),
      revalidatePath: (path, type) => {
        calls.push(type ? { fn: "revalidatePath", value: path, type } : { fn: "revalidatePath", value: path });
      },
    },
    calls,
    get updatedTags() {
      return values("updateTag");
    },
    get revalidatedTags() {
      return values("revalidateTag");
    },
    get revalidatedPaths() {
      return values("revalidatePath");
    },
    clear() {
      calls.length = 0;
    },
  };
}

/** Checks what a server action invalidated. Omitted lists are not checked; pass `[]` to expect none. */
export function expectNextCache(
  recorder: NextCacheRecorder,
  expected: { updatedTags?: string[]; revalidatedTags?: string[]; revalidatedPaths?: string[] },
) {
  const actual = {
    updatedTags: recorder.updatedTags,
    revalidatedTags: recorder.revalidatedTags,
    revalidatedPaths: recorder.revalidatedPaths,
  };
  const comparable = {
    updatedTags: expected.updatedTags ?? actual.updatedTags,
    revalidatedTags: expected.revalidatedTags ?? actual.revalidatedTags,
    revalidatedPaths: expected.revalidatedPaths ?? actual.revalidatedPaths,
  };
  assertDeepEqual(actual, comparable, "Expected Next.js cache calls to match.");
}

export function expectConsistency(
  source: RunFlowAndCollectEventsResult<unknown> | FlowRunResult<unknown>,
  expected: Partial<ConsistencyPreset>,
) {
  const consistency = isRunCollectionResult(source)
    ? source.result.consistency
    : source.consistency;
  assertTruthy(consistency, "Expected flow consistency metadata to be present.");
  const resolvedConsistency = consistency as ConsistencyPreset;
  const comparable = {
    strategy: resolvedConsistency.strategy,
    readYourOwnWrites: resolvedConsistency.readYourOwnWrites,
    invalidations: resolvedConsistency.invalidations,
  };
  const expectedComparable = {
    strategy: expected.strategy ?? comparable.strategy,
    readYourOwnWrites: expected.readYourOwnWrites ?? comparable.readYourOwnWrites,
    invalidations: expected.invalidations ?? comparable.invalidations,
  };
  assertDeepEqual(comparable, expectedComparable, "Expected consistency metadata to match.");
}

export function expectSummary(
  source: MutationEvent[] | MutationEventStore | RunFlowAndCollectEventsResult<unknown> | MutaflowTestStore,
  expected: Partial<MutationSummary>,
) {
  const summary = summarizeEvents(readEvents(source));
  const comparable = {
    total: expected.total ?? summary.total,
    success: expected.success ?? summary.success,
    error: expected.error ?? summary.error,
    cancelled: expected.cancelled ?? summary.cancelled,
    retries: expected.retries ?? summary.retries,
  };
  assertDeepEqual(summary, comparable, "Expected mutation summary to match.");
}

export function expectOptimisticState<TValue>(
  source: ResourceStore | RunFlowAndCollectEventsResult<unknown> | MutaflowTestStore | Record<string, unknown>,
  target: ResourceKey<TValue>,
  expected: TValue,
) {
  expectResource(source, target, expected);
}

export function expectRollback<TValue>(
  source: RunFlowAndCollectEventsResult<unknown>,
  target: ResourceKey<TValue>,
  expected: TValue,
) {
  assertTruthy(source.result.status === "error", "Expected flow result to have status 'error' for rollback assertion.");
  expectResource(source, target, expected);
}

export function expectReconciled<TValue>(
  source: RunFlowAndCollectEventsResult<unknown>,
  target: ResourceKey<TValue>,
  expected: TValue,
) {
  if (source.result.status !== "success") {
    throw new Error("Expected flow result to be successful for reconcile assertion.");
  }
  expectResource(source, target, expected);
}

export function summarizeEvents(events: MutationEvent[]): MutationSummary {
  return {
    total: events.length,
    success: events.filter((event) => event.type === "flow:success").length,
    error: events.filter((event) => event.type === "flow:error").length,
    cancelled: events.filter((event) => event.type === "flow:cancelled").length,
    retries: events.filter((event) => event.type === "flow:retrying").length,
  };
}

function assertTruthy(value: unknown, message: string) {
  if (!value) {
    throw new Error(message);
  }
}

function assertDeepEqual(actual: unknown, expected: unknown, message: string) {
  const actualSerialized = JSON.stringify(actual);
  const expectedSerialized = JSON.stringify(expected);

  if (actualSerialized !== expectedSerialized) {
    throw new Error(`${message}\nExpected: ${expectedSerialized}\nReceived: ${actualSerialized}`);
  }
}

function isMutaflowTestStore(value: unknown): value is MutaflowTestStore {
  return Boolean(
    value
      && typeof value === "object"
      && "store" in value
      && "events" in value
      && "getResource" in value
      && "getEvents" in value,
  );
}

function isRunCollectionResult(value: unknown): value is RunFlowAndCollectEventsResult<unknown> {
  return Boolean(
    value
      && typeof value === "object"
      && "resourceSnapshot" in value
      && "eventList" in value,
  );
}

function isResourceStore(value: unknown): value is ResourceStore {
  return Boolean(
    value
      && typeof value === "object"
      && "get" in value
      && typeof (value as { get?: unknown }).get === "function",
  );
}

function readEvents(
  source: MutationEvent[] | MutationEventStore | RunFlowAndCollectEventsResult<unknown> | MutaflowTestStore,
): MutationEvent[] {
  if (Array.isArray(source)) {
    return source;
  }

  if (isRunCollectionResult(source)) {
    return source.eventList;
  }

  if (isMutaflowTestStore(source)) {
    return source.getEvents();
  }

  return source.getEvents();
}

function readResource(
  source: ResourceStore | RunFlowAndCollectEventsResult<unknown> | MutaflowTestStore | Record<string, unknown>,
  target: string,
): unknown {
  if (isRunCollectionResult(source)) {
    return source.resourceSnapshot[target];
  }

  if (isMutaflowTestStore(source)) {
    return source.getResource(target);
  }

  if (isResourceStore(source)) {
    return source.get(target);
  }

  return source[target];
}



/** One check of `idempotencyStoreConformance`. `run` throws when the store breaks the contract. */
export type IdempotencyStoreCheck = {
  name: string;
  run: () => Promise<void>;
};

export type IdempotencyStoreConformanceOptions = {
  /**
   * A TTL short enough to wait out in a test. Default: 300 ms. Redis keeps
   * millisecond TTLs; a store with a coarser clock needs a longer one.
   */
  shortTtlMs?: number;
  /** Prefix for the keys the checks use, so they do not collide with real data. Default: a random one per run. */
  keyPrefix?: string;
};

type ConformanceRecord =
  | { state: "pending"; fingerprint: string }
  | { state: "done"; fingerprint: string; result: unknown };

/** The `IdempotencyStore` contract from `mutaflow/next/server`, restated so the testkit needs no server import. */
export type IdempotencyStoreUnderTest = {
  claim(key: string, fingerprint: string, ttlMs: number): Promise<ConformanceRecord | undefined>;
  get(key: string): Promise<ConformanceRecord | undefined>;
  complete(key: string, record: Extract<ConformanceRecord, { state: "done" }>, ttlMs: number): Promise<void>;
  release(key: string): Promise<void>;
};

function fail(message: string): never {
  throw new Error(`IdempotencyStore conformance: ${message}`);
}

function sameJson(actual: unknown, expected: unknown, what: string) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);

  if (a !== e) {
    fail(`${what}: expected ${e}, got ${a}`);
  }
}

/**
 * The checks every `IdempotencyStore` must pass: an atomic `claim`, records
 * that round-trip, `release`, and TTLs. Run them with any test runner against
 * your own store (Redis, a database table):
 *
 * ```ts
 * import { idempotencyStoreConformance } from "@mutaflow/testkit";
 *
 * for (const check of idempotencyStoreConformance(() => createRedisIdempotencyStore(redis))) {
 *   test(check.name, check.run);
 * }
 * ```
 */
export function idempotencyStoreConformance(
  createStore: () => IdempotencyStoreUnderTest | Promise<IdempotencyStoreUnderTest>,
  options: IdempotencyStoreConformanceOptions = {},
): IdempotencyStoreCheck[] {
  const shortTtlMs = options.shortTtlMs ?? 300;
  const prefix = options.keyPrefix ?? `mutaflow-conformance:${Math.random().toString(36).slice(2, 10)}`;
  const long = 60_000;
  let counter = 0;
  const key = (label: string) => `${prefix}:${label}:${(counter += 1)}`;
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  return [
    {
      name: "claim takes a new key and reports the pending record to later claims",
      async run() {
        const store = await createStore();
        const k = key("claim");

        if ((await store.claim(k, "fp-1", long)) !== undefined) {
          fail("claim on a new key must return undefined");
        }

        sameJson(await store.claim(k, "fp-2", long), { state: "pending", fingerprint: "fp-1" }, "second claim");
        sameJson(await store.get(k), { state: "pending", fingerprint: "fp-1" }, "get after claim");
      },
    },
    {
      name: "get returns undefined for a key that was never claimed",
      async run() {
        const store = await createStore();
        const value = await store.get(key("missing"));

        if (value !== undefined) {
          fail(`get on a missing key must return undefined, got ${JSON.stringify(value)}`);
        }
      },
    },
    {
      name: "complete stores the result, and claim and get return it",
      async run() {
        const store = await createStore();
        const k = key("complete");
        const result = { id: "order-1", total: 12.5, items: [{ sku: "a", qty: 2 }], note: "Grüße ✓", paid: true, refund: null };

        await store.claim(k, "fp", long);
        await store.complete(k, { state: "done", fingerprint: "fp", result }, long);

        sameJson(await store.get(k), { state: "done", fingerprint: "fp", result }, "get after complete");
        sameJson(await store.claim(k, "fp", long), { state: "done", fingerprint: "fp", result }, "claim after complete");
      },
    },
    {
      name: "release frees the key for the next claim",
      async run() {
        const store = await createStore();
        const k = key("release");

        await store.claim(k, "fp", long);
        await store.release(k);

        if ((await store.get(k)) !== undefined) {
          fail("get after release must return undefined");
        }

        if ((await store.claim(k, "fp", long)) !== undefined) {
          fail("claim after release must take the key");
        }
      },
    },
    {
      name: "claim is atomic: of many concurrent claims, exactly one takes the key",
      async run() {
        const store = await createStore();
        const k = key("race");
        const results = await Promise.all(Array.from({ length: 25 }, (_, index) => store.claim(k, `fp-${index}`, long)));
        const winners = results.filter((result) => result === undefined).length;

        if (winners !== 1) {
          fail(`expected exactly one claim to take the key, ${winners} did`);
        }
      },
    },
    {
      name: "keys are independent",
      async run() {
        const store = await createStore();
        const a = key("a");
        const b = key("b");

        await store.claim(a, "fp-a", long);

        if ((await store.claim(b, "fp-b", long)) !== undefined) {
          fail("claiming one key must not affect another");
        }

        await store.release(a);
        sameJson(await store.get(b), { state: "pending", fingerprint: "fp-b" }, "the other key after release");
      },
    },
    {
      name: "a pending claim expires after its TTL",
      async run() {
        const store = await createStore();
        const k = key("ttl-pending");

        await store.claim(k, "fp", shortTtlMs);
        await wait(shortTtlMs * 2 + 50);

        if ((await store.claim(k, "fp", long)) !== undefined) {
          fail("a claim past its TTL must be taken again");
        }
      },
    },
    {
      name: "a stored result expires after its TTL",
      async run() {
        const store = await createStore();
        const k = key("ttl-done");

        await store.claim(k, "fp", long);
        await store.complete(k, { state: "done", fingerprint: "fp", result: 1 }, shortTtlMs);
        await wait(shortTtlMs * 2 + 50);

        if ((await store.get(k)) !== undefined) {
          fail("a result past its TTL must be gone");
        }
      },
    },
  ];
}
