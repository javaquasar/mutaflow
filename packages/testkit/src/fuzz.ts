import type { InternalRunOptions } from "./internal.js";
import {
  createMutationEventStore,
  createRecording,
  getFlowName,
  runFlow,
  type FlowDefinition,
  type FlowRunResult,
  type MutationEvent,
  type MutationRecording,
  type ResourceStore,
} from "mutaflow";

/**
 * Race fuzzing: runs the same mutations many times, each time with another
 * order of starts, server answers and cancels, and checks an invariant after
 * each. Bugs that need a rare order (an old answer that lands after a new
 * one, a cancel between the request and the answer) show up in seconds, with
 * a seed that repeats the order and a recording for `replayRecording`.
 */

/** A seeded random source: the same seed gives the same numbers. */
export type FuzzRandom = {
  /** A number in [0, 1). */
  next(): number;
  /** An integer in [min, max]. */
  int(min: number, max: number): number;
  pick<T>(items: readonly T[]): T;
  chance(probability: number): boolean;
};

/** One run of a fuzz case: a flow and its input. */
export type FuzzOperation = {
  flow: FlowDefinition<any, any, any, any>;
  input: unknown;
};

/** The server the runs talk to, by flow name: it gets the input when the request arrives. */
export type FuzzServer = Record<string, (input: any) => unknown>;

/** A fresh world for one fuzz case. */
export type FuzzSetup = {
  /** The client state, e.g. `createResourceStore({ todo })`. */
  store: ResourceStore;
  /**
   * The server, by flow name. A handler runs when the request arrives, in the
   * order the requests are sent; the answers come back in a random order. A
   * handler that throws or returns `actionFailure` is the answer. A flow
   * without a handler gets `undefined`.
   */
  server: FuzzServer;
};

export type FuzzInvariantContext = {
  store: ResourceStore;
  events: MutationEvent[];
  runs: Array<{ flowName: string; input: unknown; result: FlowRunResult<unknown> | undefined }>;
};

export type FuzzFaults = {
  /** The chance that a request fails before it reaches the server (a network error). Default: 0. */
  networkError?: number;
  /** The chance that the server applies a request, but its answer is lost. Default: 0. */
  lostResponse?: number;
  /** The chance, at each step, that a run in flight is cancelled. Default: 0. */
  cancel?: number;
};

export type FuzzOptions = {
  /** Creates the store and the server for each case. */
  setup: () => FuzzSetup;
  /** The runs of one case, from a random source: e.g. 2 to 5 renames with random titles. */
  operations: (random: FuzzRandom) => FuzzOperation[];
  /**
   * Checked after every run of a case ended: throw (e.g. with `assert`) or
   * return `false` when the state is wrong, e.g. the screen shows another
   * title than the server has.
   */
  invariant: (context: FuzzInvariantContext & { server: FuzzServer }) => void | boolean | Promise<void | boolean>;
  /** The first seed. Default: 1. Case `i` uses seed `seed + i`. */
  seed?: number;
  /** How many cases. Default: 100. */
  iterations?: number;
  faults?: FuzzFaults;
  /** Tries to drop runs from a failing case that still fails. Default: true. */
  shrink?: boolean;
  /** How long a case may take before it counts as stuck. Default: 2000 ms. */
  caseTimeoutMs?: number;
};

export type FuzzFailure = {
  /** Repeats this case, shrinking included: `fuzzRaces({ ...options, seed, iterations: 1 })`. */
  seed: number;
  /** The invariant's message. */
  message: string;
  /** What happened, step by step: `start #1 renameTodo {"title":"b"}`, `answer #1`, `cancel #2`. */
  steps: string[];
  operations: Array<{ flowName: string; input: unknown }>;
  /** The runs of the failing case, for `replayRecording` and devtools. */
  recording: MutationRecording;
};

export type FuzzResult = {
  ok: boolean;
  /** How many cases ran. */
  cases: number;
  failure?: FuzzFailure;
};

/** mulberry32: small, fast and good enough to shuffle events. */
export function createFuzzRandom(seed: number): FuzzRandom {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };

  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: (items) => items[Math.floor(next() * items.length)]!,
    chance: (probability) => next() < probability,
  };
}

// setImmediate where there is one: timers wait 1 to 16 ms, and a case takes hundreds of turns.
const nextTurn: (callback: () => void) => void =
  typeof (globalThis as { setImmediate?: unknown }).setImmediate === "function"
    ? (callback) => (globalThis as unknown as { setImmediate: (callback: () => void) => void }).setImmediate(callback)
    : (callback) => setTimeout(callback, 0);

function idle() {
  return new Promise<void>((resolve) => nextTurn(resolve));
}

function describe(value: unknown) {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** How many orders a smaller case gets while shrinking. */
const SHRINK_ORDERS = 20;

type Pending = { index: number; settle: () => void; label: string };

type CaseOutcome = { ok: true } | { ok: false; message: string; steps: string[]; recording: MutationRecording };

async function runCase(options: FuzzOptions, operations: FuzzOperation[], seed: number): Promise<CaseOutcome> {
  const random = createFuzzRandom(seed ^ 0x5bd1e995);
  // Each case gets its own copies of the flows, so their queues and coalescers start empty.
  const faults = options.faults ?? {};
  const { store, server } = options.setup();
  const events = createMutationEventStore();
  const steps: string[] = [];
  const pending: Pending[] = [];
  const controllers: AbortController[] = [];
  const settled = new Set<number>();
  const results: Array<FlowRunResult<unknown> | undefined> = [];
  const runPromises: Promise<void>[] = [];
  const copies = new Map<FlowDefinition<any, any, any, any>, FlowDefinition<any, any, any, any>>();
  const deadline = Date.now() + (options.caseTimeoutMs ?? 2000);

  /** The flow with its action replaced: the request reaches `server` now, the answer comes when the fuzzer says. */
  function copyOf(flow: FlowDefinition<any, any, any, any>) {
    let copy = copies.get(flow);

    if (!copy) {
      const flowName = getFlowName(flow);
      const { concurrency } = flow.config;
      copy = {
        ...flow,
        config: {
          ...flow.config,
          name: flowName,
          ...(concurrency && typeof concurrency === "object" ? { concurrency: { ...concurrency, tabs: false } } : {}),
          action: (input: unknown, context: { signal: AbortSignal; flowId: string }) => {
            const index = Number(context.flowId.slice(context.flowId.lastIndexOf("-") + 1));
            let answer: () => unknown;

            if (random.chance(faults.networkError ?? 0)) {
              answer = () => {
                throw new TypeError("fuzz: network error");
              };
            } else {
              let value: unknown;
              let failed: unknown;
              let threw = false;

              try {
                value = server[flowName]?.(input);
              } catch (error) {
                threw = true;
                failed = error;
              }

              answer = random.chance(faults.lostResponse ?? 0)
                ? () => {
                    throw new TypeError("fuzz: the response was lost");
                  }
                : () => {
                    if (threw) throw failed;
                    return value;
                  };
            }

            return new Promise((resolve, reject) => {
              const done = () => {
                context.signal.removeEventListener("abort", onAbort);
                const at = pending.findIndex((item) => item.settle === done);
                if (at !== -1) pending.splice(at, 1);
              };
              const onAbort = () => {
                done();
                const error = new Error("Mutation cancelled");
                error.name = "AbortError";
                reject(error);
              };
              const settle = () => {
                done();
                try {
                  resolve(answer());
                } catch (error) {
                  reject(error);
                }
              };

              context.signal.addEventListener("abort", onAbort, { once: true });
              pending.push({ index, settle, label: `answer #${index}` });
            });
          },
        },
      } as FlowDefinition<any, any, any, any>;
      copies.set(flow, copy);
    }

    return copy;
  }

  /** Lets the runs go on until they wait for an answer, a turn or a timer. */
  async function quiet() {
    let last = "";
    let same = 0;

    while (same < 3) {
      await idle();
      const now = `${events.getEvents().length}:${pending.length}:${settled.size}`;
      same = now === last ? same + 1 : 0;
      last = now;
    }
  }

  let next = 0;

  while (next < operations.length || settled.size < operations.length) {
    if (Date.now() > deadline) {
      steps.push("stuck: a run never ended");
      break;
    }

    await quiet();
    const inFlight = controllers.map((controller, index) => ({ controller, index })).filter(({ index }) => !settled.has(index));
    const choices: Array<() => void> = [];

    if (next < operations.length) {
      choices.push(() => {
        const index = next;
        const operation = operations[index]!;
        const controller = new AbortController();
        controllers[index] = controller;
        next += 1;
        steps.push(`start #${index} ${getFlowName(operation.flow)} ${describe(operation.input)}`);
        const runOptions: InternalRunOptions = {
          store,
          events,
          flowId: `fuzz-${index}`,
          retries: 0,
          undoDelayMs: 0,
          signal: controller.signal,
        };
        runPromises.push(
          runFlow(copyOf(operation.flow), operation.input as never, runOptions)
            .then(
              (result) => {
                results[index] = result as FlowRunResult<unknown>;
              },
              (error: unknown) => {
                steps.push(`#${index} threw ${String(error)}`);
              },
            )
            .finally(() => {
              settled.add(index);
            }),
        );
      });
    }

    for (const item of pending) {
      choices.push(() => {
        steps.push(item.label);
        item.settle();
      });
    }

    if (inFlight.length > 0 && random.chance(faults.cancel ?? 0)) {
      const { controller, index } = random.pick(inFlight);
      steps.push(`cancel #${index}`);
      controller.abort();
      continue;
    }

    if (choices.length === 0) {
      // Waiting on a timer (coalescing, an undo window): let it fire.
      await new Promise((resolve) => setTimeout(resolve, 2));
      continue;
    }

    random.pick(choices)();
  }

  await Promise.race([Promise.all(runPromises), new Promise((resolve) => setTimeout(resolve, 50))]);

  const context = {
    store,
    server,
    events: events.getEvents(),
    runs: operations.map((operation, index) => ({ flowName: getFlowName(operation.flow), input: operation.input, result: results[index] })),
  };
  let message: string | undefined = steps.at(-1)?.startsWith("stuck") ? "a run never ended" : undefined;

  if (!message) {
    try {
      if ((await options.invariant(context)) === false) {
        message = "the invariant returned false";
      }
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
  }

  return message === undefined ? { ok: true } : { ok: false, message, steps, recording: createRecording(events) };
}

/**
 * Runs the mutations of `operations` many times in random orders, and checks
 * `invariant` after each case:
 *
 * ```ts
 * const result = await fuzzRaces({
 *   setup: () => {
 *     const db = { title: "Milk", version: 1 };
 *     return {
 *       store: createResourceStore({ todo: { ...db } }),
 *       server: { renameTodo: (input) => Object.assign(db, { title: input.title, version: db.version + 1 }) && { ...db } },
 *     };
 *   },
 *   operations: (random) => Array.from({ length: random.int(2, 4) }, () => ({ flow: renameFlow, input: { title: random.pick(["a", "b", "c"]) } })),
 *   invariant: ({ store, server }) => assert.equal(store.get("todo").title, db.title),
 *   faults: { lostResponse: 0.1, cancel: 0.1 },
 * });
 * expectNoRaces(result);
 * ```
 *
 * Each case starts the runs one after another, and between the starts the
 * server answers runs in flight in a random order; with `faults`, requests
 * fail, answers are lost and runs are cancelled. Runs are not retried. The
 * first case that breaks the invariant is shrunk to fewer runs that still
 * break it, and returned with its seed and a recording.
 */
export async function fuzzRaces(options: FuzzOptions): Promise<FuzzResult> {
  const first = options.seed ?? 1;
  const iterations = options.iterations ?? 100;

  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const seed = first + iteration;
    let operations = options.operations(createFuzzRandom(seed));
    let outcome = await runCase(options, operations, seed);

    if (outcome.ok) {
      continue;
    }

    // Shrinks: drops runs one by one while the case still fails. Fewer runs
    // take another order, so each smaller case gets a few orders to fail in.
    if (options.shrink ?? true) {
      for (let index = operations.length - 1; index >= 0 && operations.length > 1; index -= 1) {
        const fewer = operations.filter((_, at) => at !== index);

        for (let order = 0; order < SHRINK_ORDERS; order += 1) {
          const retry = await runCase(options, fewer, seed + order * 7919);

          if (!retry.ok) {
            operations = fewer;
            outcome = retry;
            break;
          }
        }
      }
    }

    return {
      ok: false,
      cases: iteration + 1,
      failure: {
        seed,
        message: outcome.message,
        steps: outcome.steps,
        operations: operations.map((operation) => ({ flowName: getFlowName(operation.flow), input: operation.input })),
        recording: outcome.recording,
      },
    };
  }

  return { ok: true, cases: iterations };
}

/** Throws with the seed, the steps and the invariant's message when a case failed. */
export function expectNoRaces(result: FuzzResult): void {
  if (result.ok || !result.failure) {
    return;
  }

  const { failure } = result;
  throw new Error(
    `A race broke the invariant (seed ${failure.seed}, after ${result.cases} cases): ${failure.message}\n` +
      `Steps:\n${failure.steps.map((step) => `  ${step}`).join("\n")}\n` +
      "Repeat it with { seed, iterations: 1 }, or save failure.recording and replay it with replayRecording.",
  );
}
