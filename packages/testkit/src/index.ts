import type { InternalRunOptions } from "./internal.js";
import {
  createMutationEventStore,
  createResourceStore,
  getFlowName,
  parseRecording,
  resolveFlowContract,
  reviveMutationError,
  runFlow,
  type ConsistencyPreset,
  type FlowContract,
  type FlowDefinition,
  type FlowRunOptions,
  type FlowRunResult,
  type InvalidateEntry,
  type MutationEvent,
  type MutationEventStore,
  type MutationEventType,
  type MutationRecording,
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
  assertDeepEqual(
    readEvents(source).map((event) => event.type),
    expectedTypes,
    "Expected mutation event sequence to match.",
  );
}

export function expectResource<TValue>(
  source: ResourceStore | RunFlowAndCollectEventsResult<unknown> | MutaflowTestStore | Record<string, unknown>,
  target: ResourceKey<TValue>,
  expected: TValue,
) {
  assertDeepEqual(readResource(source, target), expected, `Expected resource '${target}' to match.`);
}

export function expectInvalidations(source: RunFlowAndCollectEventsResult<unknown> | FlowRunResult<unknown>, expected: InvalidateEntry[]) {
  const invalidations = isRunCollectionResult(source) ? (source.result.invalidations ?? []) : (source.invalidations ?? []);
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
        : {
            updateTag: (tag: string) => {
              calls.push({ fn: "updateTag", value: tag });
            },
          }),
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
  const consistency = isRunCollectionResult(source) ? source.result.consistency : source.consistency;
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

export function expectRollback<TValue>(source: RunFlowAndCollectEventsResult<unknown>, target: ResourceKey<TValue>, expected: TValue) {
  assertTruthy(source.result.status === "error", "Expected flow result to have status 'error' for rollback assertion.");
  expectResource(source, target, expected);
}

export function expectReconciled<TValue>(source: RunFlowAndCollectEventsResult<unknown>, target: ResourceKey<TValue>, expected: TValue) {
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
    value && typeof value === "object" && "store" in value && "events" in value && "getResource" in value && "getEvents" in value,
  );
}

function isRunCollectionResult(value: unknown): value is RunFlowAndCollectEventsResult<unknown> {
  return Boolean(value && typeof value === "object" && "resourceSnapshot" in value && "eventList" in value);
}

function isResourceStore(value: unknown): value is ResourceStore {
  return Boolean(value && typeof value === "object" && "get" in value && typeof (value as { get?: unknown }).get === "function");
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

type ConformanceRecord = { state: "pending"; fingerprint: string } | { state: "done"; fingerprint: string; result: unknown };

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

/** One mutation in a coverage check, with a sample input and result to resolve its contract. */
export type CoverageMutation = {
  /** Shown in the report. Defaults to the mutation's or flow's name. */
  name?: string;
  /** A `defineMutation` mutation, a flow, or a bare contract. */
  mutation?: { name: string; contract: FlowContract<any, any> };
  flow?: FlowDefinition<any, any, any, any>;
  contract?: FlowContract<any, any>;
  input: unknown;
  result: unknown;
};

export type ContractCoverageReport = {
  /** Every read, with the mutations that refresh it. */
  reads: Array<{ name: string; entries: InvalidateEntry[]; refreshedBy: string[] }>;
  /** Every mutation, with what it invalidates and the reads that refreshes. */
  mutations: Array<{ name: string; invalidations: InvalidateEntry[]; refreshes: string[] }>;
  /** Reads no mutation refreshes: after any change, they show old data until they expire. */
  staleReads: string[];
  /** Invalidations no read depends on: a typo, or a read that is not in the check. */
  unusedInvalidations: Array<{ mutation: string; entry: InvalidateEntry }>;
  /** Mutations that invalidate nothing. */
  silentMutations: string[];
  /** The read × mutation matrix as a Markdown table, for a PR or a doc. */
  toMarkdown(): string;
};

function entryKey(entry: InvalidateEntry) {
  return `${entry.kind}:${entry.value}`;
}

function coverageName(mutation: CoverageMutation, index: number): string {
  return mutation.name ?? mutation.mutation?.name ?? mutation.flow?.config.name ?? `mutation #${index + 1}`;
}

function coverageContract(mutation: CoverageMutation): FlowContract<unknown, unknown> {
  if (mutation.mutation) {
    return mutation.mutation.contract;
  }

  if (mutation.flow) {
    return { invalidate: mutation.flow.config.invalidate, consistency: mutation.flow.config.consistency };
  }

  return mutation.contract ?? {};
}

/**
 * Checks the cache contract of an app as a whole: which reads each mutation
 * refreshes, which reads nothing refreshes (stale after a change), and which
 * invalidations no read uses (often a typo in a tag).
 *
 * Reads are the cache tags (and paths) of the app's cached data; mutations
 * are resolved with a sample input and result, so use the same ids in both:
 *
 * ```ts
 * const report = checkContractCoverage({
 *   reads: {
 *     "todo list": [todoTags.todos.list()],
 *     "todo page": [todoTags.todos.byId("t1"), todoPaths.todos.byId("t1")],
 *   },
 *   mutations: [
 *     { mutation: createTodo, input: { title: "x" }, result: { id: "t1", title: "x" } },
 *     { mutation: toggleTodo, input: { id: "t1", done: true }, result: { id: "t1", done: true } },
 *   ],
 * });
 * expectContractCoverage(report);
 * ```
 */
export function checkContractCoverage(options: {
  reads: Record<string, InvalidateEntry[]>;
  mutations: CoverageMutation[];
}): ContractCoverageReport {
  const reads = Object.entries(options.reads).map(([name, entries]) => ({
    name,
    entries,
    keys: new Set(entries.map(entryKey)),
    refreshedBy: [] as string[],
  }));
  const mutations: ContractCoverageReport["mutations"] = [];
  const unusedInvalidations: ContractCoverageReport["unusedInvalidations"] = [];
  const silentMutations: string[] = [];

  options.mutations.forEach((mutation, index) => {
    const name = coverageName(mutation, index);
    const { invalidations } = resolveFlowContract(coverageContract(mutation), mutation.input, mutation.result);
    const refreshes: string[] = [];

    for (const read of reads) {
      if (invalidations.some((entry) => read.keys.has(entryKey(entry)))) {
        refreshes.push(read.name);
        read.refreshedBy.push(name);
      }
    }

    for (const entry of invalidations) {
      if (!reads.some((read) => read.keys.has(entryKey(entry)))) {
        unusedInvalidations.push({ mutation: name, entry });
      }
    }

    if (invalidations.length === 0) {
      silentMutations.push(name);
    }

    mutations.push({ name, invalidations, refreshes });
  });

  const report: ContractCoverageReport = {
    reads: reads.map(({ name, entries, refreshedBy }) => ({ name, entries, refreshedBy })),
    mutations,
    staleReads: reads.filter((read) => read.refreshedBy.length === 0).map((read) => read.name),
    unusedInvalidations,
    silentMutations,
    toMarkdown() {
      // Backslashes first, so a name ending in "\" cannot undo the escape of a "|".
      const escape = (text: string) => text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
      const header = `| Read | ${mutations.map((mutation) => escape(mutation.name)).join(" | ")} |`;
      const divider = `|---|${mutations.map(() => ":-:").join("|")}|`;
      const rows = reads.map(
        (read) =>
          `| ${escape(read.name)} | ${mutations.map((mutation) => (mutation.refreshes.includes(read.name) ? "✓" : "")).join(" | ")} |`,
      );
      return [header, divider, ...rows].join("\n");
    },
  };

  return report;
}

/**
 * Fails when a read is never refreshed, a mutation invalidates something no
 * read uses, or a mutation invalidates nothing. Allow the known exceptions.
 */
export function expectContractCoverage(
  report: ContractCoverageReport,
  allow: { staleReads?: string[]; unusedInvalidations?: boolean; silentMutations?: string[] } = {},
): void {
  const problems: string[] = [];

  for (const read of report.staleReads.filter((name) => !allow.staleReads?.includes(name))) {
    problems.push(`no mutation refreshes the read "${read}"`);
  }

  if (!allow.unusedInvalidations) {
    for (const { mutation, entry } of report.unusedInvalidations) {
      problems.push(`${mutation} invalidates ${entry.kind} "${entry.value}", which no read uses`);
    }
  }

  for (const mutation of report.silentMutations.filter((name) => !allow.silentMutations?.includes(name))) {
    problems.push(`${mutation} invalidates nothing`);
  }

  if (problems.length > 0) {
    throw new Error(`Cache contract coverage:\n- ${problems.join("\n- ")}\n\n${report.toMarkdown()}`);
  }
}

/** One run of a replay: what the recording says happened, and what happened now. */
export type ReplayedRun = {
  flowId: string;
  flowName: string;
  recorded: MutationEventType[];
  replayed: MutationEventType[];
  /** The result of the run in the replay; undefined if its flow was not given. */
  result?: FlowRunResult<unknown>;
  matches: boolean;
};

export type ReplayResult = {
  runs: ReplayedRun[];
  /** Every event of the replay, in order. */
  events: MutationEvent[];
  /** The resource store the replay ran against. */
  store: ResourceStore;
  /** One line per difference between the recording and the replay. */
  differences: string[];
  matches: boolean;
};

export type ReplayOptions = {
  /** The flows of the recorded runs, matched by name. */
  flows: FlowDefinition<any, any, any, any>[];
  /** The state before the first run, e.g. the data on the page when the bug happened. */
  store?: ResourceStore;
  /**
   * Call these instead of answering with the recorded results, by flow name:
   * e.g. a fake server, to see how the flows behave against a fix on the server.
   */
  actions?: Record<string, (input: any, context: { attempt: number; mutationId: string; signal: AbortSignal }) => unknown>;
  /** How long to wait for a run to reach the next step of the recording. Default: 1000 ms. */
  stepTimeoutMs?: number;
};

type Outcome = { kind: "result"; value: unknown } | { kind: "error"; error: unknown };

type Waiting = {
  answer(outcome: Outcome): void;
};

type Step =
  | { kind: "start"; flowId: string }
  | { kind: "answer"; flowId: string; attempt: number; outcome: Outcome }
  | { kind: "cancel"; flowId: string };

function answerKey(flowId: string, attempt: number) {
  return `${flowId}#${attempt}`;
}

function idle() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** The steps a replay takes: runs start, actions answer and runs are cancelled where the recording says. */
function planSteps(recording: MutationRecording): Step[] {
  const steps: Step[] = [];
  const started = new Set<string>();
  const answered = new Set<string>();

  for (const event of recording.events) {
    const { flowId } = event;

    if (!started.has(flowId)) {
      started.add(flowId);
      steps.push({ kind: "start", flowId });
      continue;
    }

    if (event.type === "flow:retrying") {
      steps.push({ kind: "answer", flowId, attempt: event.attempt, outcome: { kind: "error", error: reviveMutationError(event.error) } });
      continue;
    }

    if (event.type === "flow:cancelled") {
      steps.push({ kind: "cancel", flowId });
      continue;
    }

    const key = answerKey(flowId, event.attempt);

    if (answered.has(key)) {
      continue;
    }

    // The answer of the last attempt: a result, or the error it failed with.
    // A run that failed after the action succeeded (in reconcile, say) still has its result.
    if (event.type === "flow:success" || ((event.type === "flow:error" || event.type === "flow:queued") && event.result !== undefined)) {
      answered.add(key);
      steps.push({ kind: "answer", flowId, attempt: event.attempt, outcome: { kind: "result", value: event.result } });
    } else if (event.type === "flow:error" || event.type === "flow:queued") {
      answered.add(key);
      steps.push({ kind: "answer", flowId, attempt: event.attempt, outcome: { kind: "error", error: reviveMutationError(event.error) } });
    }
  }

  return steps;
}

/**
 * Runs the runs of a recording (`createRecording` from `mutaflow`) again,
 * against the flow code of now: they start, their actions answer and they are
 * cancelled in the order the recording has, with the recorded results and
 * errors. The replay then compares the events of each run with the recorded
 * ones. A race that lost an update in production is a test:
 *
 * ```ts
 * const replay = await replayRecording(parseRecording(json), { flows: [renameFlow], store });
 * expectReplayToMatch(replay);        // the flows behave as recorded
 * expect(replay.store.get(key))...    // or: check the state they leave
 * ```
 *
 * Undo windows are shortened to 1 ms, and runs share no locks with other
 * tabs. Runs of flows not in `flows` are reported as differences.
 */
export async function replayRecording(recordingOrJson: MutationRecording | string, options: ReplayOptions): Promise<ReplayResult> {
  const recording = parseRecording(recordingOrJson);
  const store = options.store ?? createResourceStore();
  const events = createMutationEventStore();
  const stepTimeoutMs = options.stepTimeoutMs ?? 1000;
  const flowsByName = new Map(options.flows.map((flow) => [getFlowName(flow), flow]));
  const differences: string[] = [];

  const recordedRuns = new Map<string, { flowName: string; events: typeof recording.events }>();
  for (const event of recording.events) {
    const run = recordedRuns.get(event.flowId) ?? { flowName: event.flowName, events: [] };
    run.events.push(event);
    recordedRuns.set(event.flowId, run);
  }

  const waiting = new Map<string, Waiting>();
  const answers = new Map<string, Outcome>();
  const answeredEarly = new Set<string>();
  const controllers = new Map<string, AbortController>();
  const settled = new Set<string>();
  const results = new Map<string, Promise<FlowRunResult<unknown> | undefined>>();
  const replayFlows = new Map<string, FlowDefinition<any, any, any, any>>();

  for (const step of planSteps(recording)) {
    if (step.kind === "answer") {
      answers.set(answerKey(step.flowId, step.attempt), step.outcome);
    }
  }

  /** The flow with its action replaced by the recorded answers, one copy per flow for the whole replay. */
  function replayFlowFor(flowName: string) {
    const flow = flowsByName.get(flowName);

    if (!flow) {
      return undefined;
    }

    let copy = replayFlows.get(flowName);

    if (!copy) {
      const live = options.actions?.[flowName];
      const { concurrency } = flow.config;
      copy = {
        ...flow,
        config: {
          ...flow.config,
          name: flowName,
          // The replay runs alone: no locks shared with other tabs.
          ...(concurrency && typeof concurrency === "object" ? { concurrency: { ...concurrency, tabs: false } } : {}),
          action: async (input: unknown, context: { flowId: string; mutationId: string; attempt: number; signal: AbortSignal }) => {
            if (live) {
              return await live(input, context);
            }

            const key = answerKey(context.flowId, context.attempt);

            return new Promise((resolve, reject) => {
              const answer = (outcome: Outcome) => {
                waiting.delete(key);
                context.signal.removeEventListener("abort", onAbort);
                if (outcome.kind === "result") {
                  resolve(outcome.value);
                } else {
                  reject(outcome.error);
                }
              };
              const onAbort = () => {
                const error = new Error("Mutation cancelled");
                error.name = "AbortError";
                answer({ kind: "error", error });
              };

              if (context.signal.aborted) {
                onAbort();
                return;
              }

              context.signal.addEventListener("abort", onAbort, { once: true });

              const recorded = answers.get(key);

              // No recorded answer (the run was cancelled before its action, say):
              // it waits for a cancel step, or fails when the replay ends.
              if (recorded && answeredEarly.has(key)) {
                answer(recorded);
              } else {
                waiting.set(key, { answer });
              }
            });
          },
        },
      };
      replayFlows.set(flowName, copy);
    }

    return copy as FlowDefinition<any, any, any, any>;
  }

  /** Waits until the condition holds, or nothing has happened for a while (runs wait for each other). */
  async function waitFor(condition: () => boolean) {
    const until = Date.now() + stepTimeoutMs;
    let quiet = 0;
    let last = "";

    while (!condition() && Date.now() < until && quiet < 25) {
      await idle();
      const now = `${events.getEvents().length}:${waiting.size}:${settled.size}`;
      quiet = now === last ? quiet + 1 : 0;
      last = now;
    }
  }

  function start(flowId: string) {
    const recorded = recordedRuns.get(flowId)!;
    const flow = replayFlowFor(recorded.flowName);

    if (!flow) {
      differences.push(`${recorded.flowName} (${flowId}): no flow with this name was given to replayRecording`);
      settled.add(flowId);
      results.set(flowId, Promise.resolve(undefined));
      return;
    }

    const first = recorded.events[0]!;
    const controller = new AbortController();
    const retrying = recorded.events.filter((event) => event.type === "flow:retrying").length;
    const hadUndoWindow = recorded.events.some((event) => event.type === "flow:undo-window");
    controllers.set(flowId, controller);

    const runOptions: InternalRunOptions = {
      store,
      events,
      flowId,
      ...(first.mutationId ? { mutationId: first.mutationId } : {}),
      ...(first.meta ? { meta: first.meta } : {}),
      retries: retrying,
      signal: controller.signal,
      undoDelayMs: hadUndoWindow ? 1 : 0,
    };
    const run = runFlow(flow, first.input, runOptions)
      .then(
        (result) => result,
        (error: unknown) => {
          differences.push(`${recorded.flowName} (${flowId}): runFlow threw ${String(error)}`);
          return undefined;
        },
      )
      .finally(() => settled.add(flowId));

    results.set(flowId, run);
  }

  for (const step of planSteps(recording)) {
    if (step.kind === "start") {
      start(step.flowId);
      await idle();
      continue;
    }

    if (step.kind === "cancel") {
      if (!settled.has(step.flowId)) {
        controllers.get(step.flowId)?.abort();
      }
      await waitFor(() => settled.has(step.flowId));
      continue;
    }

    const key = answerKey(step.flowId, step.attempt);
    await waitFor(() => waiting.has(key) || settled.has(step.flowId));
    const pending = waiting.get(key);

    if (pending) {
      pending.answer(step.outcome);
      await idle();
    } else {
      answeredEarly.add(key);
    }
  }

  // Answer whatever still waits, so every run ends; answering lets queued runs call theirs.
  for (let round = 0; round < 1000; round += 1) {
    await waitFor(() => results.size === settled.size);
    const next = [...waiting][0];

    if (!next) {
      break;
    }

    const [key, pending] = next;
    pending.answer(
      answers.get(key) ?? {
        kind: "error",
        error: new Error(`replay: the recording has no answer for ${key.replace("#", ", attempt ")}`),
      },
    );
  }

  const runs: ReplayedRun[] = [];

  for (const [flowId, recorded] of recordedRuns) {
    const result = await results.get(flowId);
    const recordedTypes = recorded.events.map((event) => event.type);
    const replayedTypes = events
      .getEvents()
      .filter((event) => event.flowId === flowId)
      .map((event) => event.type);
    const matches =
      result !== undefined &&
      recordedTypes.length === replayedTypes.length &&
      recordedTypes.every((type, index) => type === replayedTypes[index]);

    if (result !== undefined && !matches) {
      differences.push(
        `${recorded.flowName} (${flowId}):\n  recorded: ${recordedTypes.join(" → ")}\n  replayed: ${replayedTypes.join(" → ")}`,
      );
    }

    runs.push({
      flowId,
      flowName: recorded.flowName,
      recorded: recordedTypes,
      replayed: replayedTypes,
      ...(result !== undefined ? { result } : {}),
      matches,
    });
  }

  return {
    runs,
    events: events.getEvents(),
    store,
    differences,
    matches: differences.length === 0,
  };
}

/** Throws, listing the differences, unless the replay behaved as recorded. */
export function expectReplayToMatch(replay: ReplayResult): void {
  if (!replay.matches) {
    throw new Error(`The replay differs from the recording:\n${replay.differences.map((line) => `- ${line}`).join("\n")}`);
  }
}
export {
  createFuzzRandom,
  expectNoRaces,
  fuzzRaces,
  type FuzzFailure,
  type FuzzFaults,
  type FuzzInvariantContext,
  type FuzzOperation,
  type FuzzOptions,
  type FuzzRandom,
  type FuzzResult,
  type FuzzServer,
  type FuzzSetup,
} from "./fuzz.js";
