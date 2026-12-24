import { actionFailure, isActionFailure, isFlowActionError, type ActionFailure, type MutaflowFailureCode } from "./core/actionFailure.js";

/**
 * Mutations of several steps that must all happen or be undone: reserve
 * stock, charge the card, confirm the order. Each step has a compensation;
 * when a step fails, the steps done so far are compensated in reverse order.
 * With a mutation id and a store, the progress is kept: a retry of the same
 * mutation goes on from the step it stopped at.
 */

export type SagaStepContext<TInput> = {
  input: TInput;
  /** Results of the steps done so far, by step name. */
  results: Record<string, unknown>;
  mutationId?: string;
};

export type SagaStep<TInput> = {
  name: string;
  /**
   * Does the step. Return `actionFailure(...)` for an expected failure (card declined).
   * Must be safe to call twice: progress is saved after it, so a server that
   * dies in between makes a retry run it again. Use the `mutationId` as the
   * idempotency key of what it calls.
   */
  run: (context: SagaStepContext<TInput>) => Promise<unknown>;
  /** Undoes the step after a later step failed. Gets the step's result. Must be safe to call twice. */
  compensate?: (context: SagaStepContext<TInput> & { result: unknown }) => Promise<void>;
};

/**
 * `TCode` is the union of failure codes the steps return, as declared on the
 * mutation (`defineMutation<Input, Result, "out_of_stock">`), so a saga fits
 * the handler of a mutation with typed codes. A thrown error is `"saga_failed"`.
 */
export type SagaDefinition<TInput, TResult, TCode extends string = string> = {
  name: string;
  /**
   * The failure codes the steps return, for the types only: instead of the
   * third type argument, `codes: ["out_of_stock", "card_declined"]`.
   */
  codes?: readonly TCode[];
  steps: SagaStep<TInput>[];
  /** The saga's result from the results of its steps. Default: the result of the last step. */
  result?: (results: Record<string, unknown>, input: TInput) => TResult;
};

export type SagaStepState = "pending" | "done" | "compensated";

/** The progress of one run of a saga, as kept in the store. */
export type SagaState = {
  status: "running" | "done" | "failed";
  results: Record<string, unknown>;
  /**
   * The steps that are done. A step that returns nothing is not in `results`
   * once the state went through JSON. Missing in states saved before 1.3.1.
   */
  done?: string[];
  compensated: string[];
  /** The failure the saga ended with, for a retry after it failed. */
  failure?: ActionFailure<any>;
  result?: unknown;
  updatedAt: number;
};

/** Where sagas keep their progress. Each method may be sync or async. */
export type SagaStore = {
  get(key: string): SagaState | undefined | Promise<SagaState | undefined>;
  set(key: string, state: SagaState, ttlMs: number): void | Promise<void>;
};

export type SagaRunnerOptions = {
  /** Keeps the progress per mutation id, so a retry goes on where the last call stopped. */
  store?: SagaStore;
  /** How long progress is kept. Default: 24 hours, as idempotency results are. */
  ttlMs?: number;
  /** Called after each step and compensation, e.g. for logs or spans. */
  onStep?: (event: { saga: string; step: string; phase: "done" | "failed" | "compensated" | "skipped"; mutationId?: string }) => void;
};

/** Which run of a saga: its mutation id, and whose it is. */
export type SagaRunContext = {
  mutationId?: string;
  /**
   * Part of the key next to the saga name and the mutation id, usually the
   * user, as `idempotency.scope`: `{ mutationId, scope: user.id }`. Mutation
   * ids come from the client: without a scope, a call with another user's id
   * gets that user's progress and result instead of running.
   */
  scope?: string;
};

export type SagaRunner<TInput, TResult, TCode extends string = string> = {
  /** Runs the saga; a failure comes back as an `ActionFailure`, after the compensations. */
  (input: TInput, context?: SagaRunContext): Promise<TResult | ActionFailure<TInput, TCode | MutaflowFailureCode>>;
  /**
   * The progress of a run, e.g. for a status page that polls: each step and
   * its state. Pass the same `scope` the run had.
   */
  status(
    mutationId: string,
    options?: { scope?: string },
  ): Promise<{ status: SagaState["status"] | "unknown"; steps: Array<{ name: string; state: SagaStepState }> }>;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Defines a saga; run it with `createSagaRunner`. */
export function defineSaga<TInput, TResult, TCode extends string = string>(
  definition: SagaDefinition<TInput, TResult, TCode>,
): SagaDefinition<TInput, TResult, TCode> {
  const names = new Set<string>();

  for (const step of definition.steps) {
    if (names.has(step.name)) {
      throw new Error(`defineSaga(${definition.name}): two steps are named "${step.name}".`);
    }
    names.add(step.name);
  }

  return definition;
}

/** Keeps saga progress in memory: for tests and a single server. */
export function createMemorySagaStore(): SagaStore & { size(): number } {
  const states = new Map<string, { state: SagaState; expiresAt: number }>();

  return {
    get(key) {
      const entry = states.get(key);

      if (!entry || entry.expiresAt <= Date.now()) {
        states.delete(key);
        return undefined;
      }

      return structuredClone(entry.state);
    },
    set(key, state, ttlMs) {
      states.set(key, { state: structuredClone(state), expiresAt: Date.now() + ttlMs });
    },
    size() {
      return states.size;
    },
  };
}

/** Whether a step is done: also one that returned nothing. */
function isDone(state: SagaState, step: string): boolean {
  return step in state.results || state.done?.includes(step) === true;
}

function failureOf(error: unknown, step: string): ActionFailure<any> {
  if (isActionFailure(error)) {
    return error;
  }

  if (isFlowActionError(error)) {
    return error.toFailure();
  }

  return actionFailure({ code: "saga_failed", message: `The step "${step}" failed; the steps before it were undone.` });
}

/**
 * Runs a saga, keeping its progress per mutation id:
 *
 * ```ts
 * const checkout = defineSaga<CheckoutInput, { orderId: string }>({
 *   name: "checkout",
 *   steps: [
 *     { name: "reserve", run: ({ input }) => stock.reserve(input.items), compensate: ({ result }) => stock.release(result) },
 *     { name: "charge", run: ({ input }) => payments.charge(input.card, input.total), compensate: ({ result }) => payments.refund(result) },
 *     { name: "confirm", run: ({ input, results }) => orders.confirm(input.orderId, results.charge) },
 *   ],
 *   result: (results) => ({ orderId: results.confirm.id }),
 * });
 *
 * const runCheckout = createSagaRunner(checkout, { store: createRedisSagaStore(redis) });
 * // The mutation id comes from the client: scope it to the user, as idempotency.
 * export const checkoutAction = createMutationAction(checkoutMutation, (input, context) => runCheckout(input, { mutationId: context?.mutationId, scope: input.userId }), ...);
 * ```
 *
 * When a step fails (returns `actionFailure` or throws), the steps done
 * before it are compensated in reverse order and the saga returns the
 * failure: the step's own failure, or code `"saga_failed"` for a thrown error
 * (its message stays on the server, in `onStep`). A compensation that throws
 * stops there; the progress is kept, and a retry compensates the rest.
 */
export function createSagaRunner<TInput, TResult, TCode extends string = string>(
  saga: SagaDefinition<TInput, TResult, TCode>,
  options: SagaRunnerOptions = {},
): SagaRunner<TInput, TResult, TCode> {
  const ttlMs = options.ttlMs ?? DAY_MS;
  const keyOf = (mutationId: string, scope: string | undefined) =>
    `mutaflow:saga:${saga.name}:${scope !== undefined ? `${scope}:` : ""}${mutationId}`;

  const run = async function runSaga(
    input: TInput,
    context: SagaRunContext = {},
  ): Promise<TResult | ActionFailure<TInput, TCode | MutaflowFailureCode>> {
    const { mutationId } = context;
    const key = mutationId ? keyOf(mutationId, context.scope) : undefined;

    async function save(state: SagaState) {
      state.updatedAt = Date.now();

      if (key && options.store) {
        await options.store.set(key, state, ttlMs);
      }
    }

    return runWith(input, mutationId, key, save);
  } as SagaRunner<TInput, TResult, TCode>;

  async function compensate(input: TInput, state: SagaState, mutationId: string | undefined, save: (state: SagaState) => Promise<void>) {
    const done = saga.steps.filter((step) => isDone(state, step.name)).reverse();

    for (const step of done) {
      if (state.compensated.includes(step.name)) {
        continue;
      }

      await step.compensate?.({ input, results: state.results, result: state.results[step.name], ...(mutationId ? { mutationId } : {}) });
      state.compensated.push(step.name);
      await save(state);
      options.onStep?.({ saga: saga.name, step: step.name, phase: "compensated", ...(mutationId ? { mutationId } : {}) });
    }
  }

  async function runWith(
    input: TInput,
    mutationId: string | undefined,
    key: string | undefined,
    save: (state: SagaState) => Promise<void>,
  ): Promise<TResult | ActionFailure<TInput, TCode | MutaflowFailureCode>> {
    const stored = key && options.store ? await options.store.get(key) : undefined;
    const state: SagaState = stored ?? { status: "running", results: {}, compensated: [], updatedAt: Date.now() };

    if (state.status === "done") {
      return state.result as TResult;
    }

    if (state.status === "failed" && state.failure) {
      // Compensations a crash interrupted are finished first.
      await compensate(input, state, mutationId, save);
      return state.failure as ActionFailure<TInput, TCode | MutaflowFailureCode>;
    }

    for (const step of saga.steps) {
      if (isDone(state, step.name)) {
        options.onStep?.({ saga: saga.name, step: step.name, phase: "skipped", ...(mutationId ? { mutationId } : {}) });
        continue;
      }

      let outcome: unknown;
      let failed: unknown;

      try {
        outcome = await step.run({ input, results: state.results, ...(mutationId ? { mutationId } : {}) });

        if (isActionFailure(outcome)) {
          failed = outcome;
        }
      } catch (error) {
        failed = error;
      }

      if (failed !== undefined) {
        options.onStep?.({ saga: saga.name, step: step.name, phase: "failed", ...(mutationId ? { mutationId } : {}) });
        state.status = "failed";
        state.failure = failureOf(failed, step.name);
        await save(state);
        await compensate(input, state, mutationId, save);
        return state.failure as ActionFailure<TInput, TCode | MutaflowFailureCode>;
      }

      state.results[step.name] = outcome;
      state.done = [...(state.done ?? []), step.name];
      await save(state);
      options.onStep?.({ saga: saga.name, step: step.name, phase: "done", ...(mutationId ? { mutationId } : {}) });
    }

    const lastStep = saga.steps.at(-1);
    const result = saga.result ? saga.result(state.results, input) : ((lastStep ? state.results[lastStep.name] : undefined) as TResult);
    state.status = "done";
    state.result = result;
    await save(state);
    return result;
  }

  run.status = async (mutationId, statusOptions = {}) => {
    const state = options.store ? await options.store.get(keyOf(mutationId, statusOptions.scope)) : undefined;

    return {
      status: state?.status ?? "unknown",
      steps: saga.steps.map((step) => ({
        name: step.name,
        state: state?.compensated.includes(step.name) ? "compensated" : state && isDone(state, step.name) ? "done" : "pending",
      })),
    };
  };

  return run;
}
