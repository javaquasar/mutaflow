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


