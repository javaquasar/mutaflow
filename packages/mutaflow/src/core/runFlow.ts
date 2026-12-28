import { getInstalledFaultInjector } from "./faults.js";
import { resolveFlowAction } from "./action.js";
import { isFlowActionError, unwrapActionResult } from "./actionFailure.js";
import { MutationSkippedError, resolveConcurrency, schedulerFor, type ConcurrencySlot } from "./concurrency.js";
import { resolveFlowContract } from "./contract.js";
import { defaultIdRegistry, idRegistryInternals, isDependencyError } from "./tempIds.js";
import { joinCoalesced, settleCoalesced, waitForQuiet, type CoalescedOutcome, type CoalesceJoin } from "./coalesce.js";
import { acquireLock, type LockHandle } from "./locks.js";
import { commitOtherLayers, removeLayers, replaceLayers, type AppliedLayer } from "./optimisticLayers.js";
import type {
  ConsistencyPreset,
  FlowBaseContext,
  FlowDefinition,
  FlowMeta,
  FlowMiddleware,
  FlowRunInternalOptions,
  FlowRunOptions,
  FlowRunResult,
  FlowSettledHookContext,
  FlowSuccessHookContext,
  InvalidateEntry,
  MutationEvent,
} from "../types.js";

// Omit from each member of a union, so `status` still decides the type of `data`.
type OmitEach<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export function getFlowName<TInput, TResult, TMeta extends FlowMeta>(flow: FlowDefinition<TInput, TResult, TMeta>): string {
  if (flow.config.name) {
    return flow.config.name;
  }

  const action = flow.config.action;

  if (typeof action === "function") {
    return action.name || "anonymousFlow";
  }

  return action.name || action.run.name || action.kind || "anonymousFlow";
}

function createEvent<TInput, TResult, TMeta extends FlowMeta>(
  flow: FlowDefinition<TInput, TResult, TMeta>,
  event: Omit<MutationEvent, "flowName" | "timestamp">,
): MutationEvent {
  return {
    ...event,
    flowName: getFlowName(flow),
    timestamp: Date.now(),
  };
}

function resolveRedirect<TInput, TResult, TMeta extends FlowMeta>(
  flow: FlowDefinition<TInput, TResult, TMeta>,
  input: TInput,
  result: TResult,
): string | undefined {
  const { redirect } = flow.config;

  if (!redirect) {
    return undefined;
  }

  return typeof redirect === "function" ? (redirect({ input, result }) ?? undefined) : redirect;
}

function createFlowId() {
  return `flow_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 128 random bits. Unlike the flow id, it identifies the mutation on the
 * server, across all clients, so it must not collide.
 */
export function createMutationId(): string {
  const crypto = globalThis.crypto;

  // randomUUID needs a secure context; getRandomValues does not.
  if (typeof crypto?.randomUUID === "function") {
    return crypto.randomUUID();
  }

  if (typeof crypto?.getRandomValues === "function") {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  if (!warnedWeakIds) {
    warnedWeakIds = true;
    console.warn(
      "[mutaflow] No crypto.getRandomValues here (React Native's Hermes without a polyfill?): mutation ids come from Math.random, " +
        "which may repeat across devices and make the server answer one mutation with another's saved result. " +
        "Add react-native-get-random-values (import it first) or another crypto polyfill.",
    );
  }

  return Array.from({ length: 4 }, () => Math.random().toString(16).slice(2, 10).padEnd(8, "0")).join("");
}

let warnedWeakIds = false;

/** Resolves after `ms`, or rejects with an AbortError when the signal aborts first. */
function holdFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(createAbortError());
      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function createAbortError(): Error {
  const error = new Error("Mutation cancelled");
  error.name = "AbortError";
  return error;
}

function mergeMeta<TMeta extends FlowMeta>(flowMeta: TMeta | undefined, runMeta: Record<string, unknown> | undefined): TMeta {
  return {
    ...(flowMeta ?? {}),
    ...(runMeta ?? {}),
  } as TMeta;
}

async function runWithMiddleware<TInput, TResult, TMeta extends FlowMeta>(
  middleware: FlowMiddleware<TInput, TResult, TMeta>[],
  context: FlowBaseContext<TInput, TResult, TMeta>,
  action: () => Promise<TResult>,
): Promise<TResult> {
  let index = -1;

  async function dispatch(currentIndex: number): Promise<TResult> {
    if (currentIndex <= index) {
      throw new Error("Mutaflow middleware cannot call next() multiple times.");
    }

    index = currentIndex;
    const current = middleware[currentIndex];

    if (!current) {
      return action();
    }

    return current(context, () => dispatch(currentIndex + 1));
  }

  return dispatch(0);
}

type EmittedEvent = Omit<MutationEvent, "flowName" | "timestamp" | "flowId" | "meta" | "input">;

/** How long to wait out a rate-limit failure before calling again, or undefined to end the run. */
function rateLimitDelay(
  setting: boolean | { maxWaitMs?: number; maxWaits?: number } | undefined,
  error: unknown,
  waitsSoFar: number,
): number | undefined {
  if (!setting || !isFlowActionError(error) || error.code !== "rate_limited" || error.retryAfterMs === undefined) {
    return undefined;
  }

  const { maxWaitMs = 10_000, maxWaits = 2 } = setting === true ? {} : setting;
  return waitsSoFar < maxWaits && error.retryAfterMs <= maxWaitMs ? Math.max(0, error.retryAfterMs) : undefined;
}

/**
 * Whether the outbox keeps a run that ended with `error`. No answer from the
 * server (offline, a timeout): yes. An answer ends the run, except those that
 * leave the change undecided: an earlier call with this mutation id has not
 * finished (or its server died), or a change queued before was rate limited.
 */
function isUndecided(error: unknown, resent: boolean): boolean {
  return !isFlowActionError(error) || error.code === "mutation_in_progress" || (resent && error.code === "rate_limited");
}

/** Resolves after `ms`, or as soon as the run is cancelled. */
function delayUnlessAborted(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

export async function runFlow<TInput, TResult, TMeta extends FlowMeta = FlowMeta>(
  flow: FlowDefinition<TInput, TResult, TMeta>,
  input: TInput,
  publicOptions: FlowRunOptions<TMeta> = {},
): Promise<FlowRunResult<TResult, TMeta>> {
  // useOptimisticFlow, the outbox and testkit pass options apps do not see.
  const options: FlowRunInternalOptions<TMeta> = publicOptions;
  const startedAt = Date.now();
  const action = resolveFlowAction(flow.config.action);
  const { store, events, signal, retries = 0, outbox } = options;
  const ids = options.ids ? idRegistryInternals(options.ids) : defaultIdRegistry;
  // Claimed before anything is awaited, so a run started right after this one sees it.
  const createdTempId = flow.config.tempId?.from(input);
  let tempIdSettled = false;
  let rateLimitWaits = 0;
  let lastError: unknown;
  let lastCancelled = false;
  let wasQueued = false;
  // The batch this run sends for runs merged into it (`coalesce`).
  let hostBatch: Extract<CoalesceJoin, { role: "host" }>["batch"] | undefined;

  if (createdTempId) {
    ids.begin(createdTempId);
  }
  const { optimistic, reconcile } = flow.config;
  const flowId = options.flowId ?? createFlowId();
  const mutationId = options.mutationId ?? createMutationId();
  // The id the server receives: another run's when this one joins it (`coalesce`).
  let sentMutationId = mutationId;
  const optimisticTarget = optimistic?.target;
  const reconcileTarget = reconcile?.target;
  const controller = new AbortController();
  const meta = mergeMeta(flow.config.meta, options.meta);
  const hookErrors: unknown[] = [];

  const externalOptimistic = Boolean(options.applyOptimistic && optimistic?.apply);

  let optimisticApplied = false;
  // The resources that show this run's update as a layer.
  let shownLayers: AppliedLayer[] = [];
  // The optimistic update is a layer of the store (see createResourceStore).
  // A custom `rollback` keeps the older way: snapshot and write back.
  const layered = Boolean(store?.addLayer && store.removeLayer && store.commitLayer && !optimistic?.rollback);
  let optimisticSnapshot: unknown;
  let optimisticValue: unknown;

  const abortFromParent = () => controller.abort();

  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener("abort", abortFromParent, { once: true });
    }
  }

  function emit(event: EmittedEvent) {
    if (!events) {
      return;
    }

    const terminal = event.type === "flow:success" || event.type === "flow:error" || event.type === "flow:cancelled";

    events.emit(
      createEvent(flow, {
        flowId,
        mutationId,
        meta,
        input,
        ...event,
        ...(terminal ? { durationMs: Date.now() - startedAt } : {}),
      }),
    );
  }

  function traceContext(): { traceparent?: string } {
    const traceparent = events?.traceparent?.(flowId);
    return traceparent ? { traceparent } : {};
  }

  function contextFor(attempt: number): FlowBaseContext<TInput, TResult, TMeta> {
    return {
      flow,
      input,
      flowId,
      attempt,
      signal: controller.signal,
      meta,
    };
  }

  /**
   * Runs a user hook whose failure must not change the outcome of the flow
   * or prevent the remaining hooks from running.
   */
  async function callHook(hook: () => unknown) {
    try {
      await hook();
    } catch (hookError) {
      hookErrors.push(hookError);
    }
  }

  // The outbox must never turn a settled run into a failed one, nor hide it:
  // a journal that throws is reported in `hookErrors`.
  async function journal(step: () => void | Promise<void>) {
    try {
      await step();
    } catch (journalError) {
      hookErrors.push(journalError);
    }
  }

  function buildResult(
    fields: OmitEach<FlowRunResult<TResult, TMeta>, "flowId" | "mutationId" | "meta" | "optimisticTarget" | "hookErrors">,
  ): FlowRunResult<TResult, TMeta> {
    return {
      flowId,
      mutationId: sentMutationId,
      ...fields,
      optimisticTarget,
      meta,
      ...(hookErrors.length > 0 ? { hookErrors } : {}),
    };
  }

  /**
   * A run queued by an outbox that keeps optimistic updates: its layer stays
   * on screen until the outbox sends it (and removes it if it never does).
   */
  function keepsQueuedLayer(): boolean {
    return Boolean(store && !optimistic?.rollback && shownLayers.length > 0 && outbox?.keepsOptimistic?.(store));
  }

  function rollbackOptimistic(error: unknown, cancelled: boolean, attempt: number): boolean {
    if (externalOptimistic) {
      // Nothing to write back: the owner of the optimistic state discards it
      // when the surrounding transition ends. Only report it.
      if (!optimisticApplied) {
        return false;
      }

      emit({
        type: "flow:rolled-back",
        attempt,
        stage: cancelled ? "cancelled" : "rolled_back",
        error,
        target: optimisticTarget,
      });

      return true;
    }

    if (!store) {
      return false;
    }

    const layersRemoved = removeLayers(store, shownLayers);
    shownLayers = [];

    if (layered || !optimisticTarget) {
      if (!layersRemoved) {
        return false;
      }
    } else if (optimistic?.rollback) {
      try {
        store.set(optimisticTarget, optimistic.rollback(store.get(optimisticTarget), input, error));
      } catch (rollbackError) {
        hookErrors.push(rollbackError);

        if (!optimisticApplied) {
          return false;
        }

        store.set(optimisticTarget, optimisticSnapshot);
      }
    } else if (optimisticApplied) {
      // Another run changed the resource since (e.g. a newer run of a
      // "latest" flow): restoring this run's snapshot would erase its update.
      if (store.get(optimisticTarget) !== optimisticValue) {
        return false;
      }

      store.set(optimisticTarget, optimisticSnapshot);
    } else {
      return false;
    }

    emit({
      type: "flow:rolled-back",
      attempt,
      stage: cancelled ? "cancelled" : "rolled_back",
      error,
      target: optimisticTarget,
    });

    return true;
  }

  async function settleWithError(
    error: unknown,
    state: {
      attempt: number;
      attempts: number;
      cancelled: boolean;
      rolledBack: boolean;
      data?: { value: TResult };
    },
  ): Promise<FlowRunResult<TResult, TMeta>> {
    const { attempt, attempts, cancelled, rolledBack, data } = state;
    lastError = error;
    lastCancelled = cancelled;
    const resultFields = data ? { result: data.value } : {};

    if (cancelled) {
      emit({
        type: "flow:cancelled",
        attempt,
        stage: "cancelled",
        error,
        target: optimisticTarget,
      });
    }

    const errorContext = { ...contextFor(attempt), error, cancelled };
    await callHook(() => flow.config.onError?.(errorContext));

    if (!cancelled) {
      emit({
        type: "flow:error",
        attempt,
        stage: rolledBack ? "rolled_back" : "error",
        error,
        target: optimisticTarget,
        ...resultFields,
      });
    }

    await callHook(() =>
      flow.config.onSettled?.({
        ...contextFor(attempt),
        error,
        cancelled,
        ...resultFields,
      }),
    );

    return buildResult({
      status: cancelled ? "cancelled" : "error",
      attempts,
      cancelled,
      rolledBack,
      error,
      ...(data ? { data: data.value } : {}),
    });
  }

  // Held from the start of a cross-tab "drop" run, or from its turn in
  // "queue" / "latest", until its action settles.
  let tabLock: LockHandle | null = null;
  // The turn of this run among runs with its key (concurrency): released once
  // its result is part of the confirmed state, so the next run reads it.
  let releaseSlot = () => {};

  try {
    let concurrency: ReturnType<typeof resolveConcurrency> = { mode: "parallel", key: "*" };
    const lockName = () => `mutaflow:${getFlowName(flow)}:${concurrency.key}`;

    // Phase 1: preparation. Nothing has reached the server yet.
    try {
      concurrency = resolveConcurrency(flow.config.concurrency, input);

      // In "drop" mode a busy key skips the run before anything is shown.
      if (concurrency.mode === "drop" && schedulerFor(flow.config).isBusy(concurrency.key)) {
        return await settleWithError(new MutationSkippedError("busy", concurrency.key), {
          attempt: 1,
          attempts: 0,
          cancelled: true,
          rolledBack: false,
        });
      }

      // ...and so does a run with the same key in another tab.
      if (concurrency.mode === "drop" && concurrency.locks) {
        tabLock = await acquireLock(concurrency.locks, lockName(), { ifAvailable: true });

        if (!tabLock) {
          return await settleWithError(new MutationSkippedError("busy", concurrency.key), {
            attempt: 1,
            attempts: 0,
            cancelled: true,
            rolledBack: false,
          });
        }
      }

      // Only await when a hook exists, so optimistic state is applied synchronously
      // within the runFlow() call when there is nothing to wait for.
      if (flow.config.beforeRun) {
        await flow.config.beforeRun(contextFor(1));
      }

      emit({
        type: "flow:start",
        attempt: 1,
        stage: "running",
        target: optimisticTarget,
      });

      if (externalOptimistic && options.applyOptimistic) {
        // The caller owns the optimistic state (e.g. React useOptimistic) and
        // runs optimistic.apply as its reducer.
        options.applyOptimistic(input);
        optimisticApplied = true;

        emit({
          type: "flow:optimistic-applied",
          attempt: 1,
          stage: "optimistic",
          target: optimisticTarget,
        });
      } else if (store && optimistic) {
        // The input as it is now: temporary ids stay as shown.
        shownLayers = replaceLayers(optimistic, store, flowId, input, options.shownLayers ?? []);

        if (optimisticTarget && optimistic.apply && !layered) {
          try {
            optimisticSnapshot = store.get(optimisticTarget);
            optimisticValue = optimistic.apply(optimisticSnapshot, input, optimisticTarget);
            store.set(optimisticTarget, optimisticValue);
          } catch (error) {
            removeLayers(store, shownLayers);
            shownLayers = [];
            throw error;
          }
          optimisticApplied = true;
        }

        if (optimisticApplied || shownLayers.length > 0) {
          optimisticApplied = true;

          emit({
            type: "flow:optimistic-applied",
            attempt: 1,
            stage: "optimistic",
            target: optimisticTarget,
          });
        }
      }
    } catch (error) {
      return await settleWithError(error, {
        attempt: 1,
        attempts: 0,
        cancelled: controller.signal.aborted || isAbortError(error),
        rolledBack: false,
      });
    }

    const undoDelayMs = options.undoDelayMs ?? flow.config.undo?.delayMs ?? 0;

    if (outbox) {
      try {
        await outbox.begin({
          mutationId,
          flowName: getFlowName(flow),
          flowId,
          input,
          notBefore: Date.now() + undoDelayMs,
          createdAt: startedAt,
          ...(createdTempId ? { tempId: createdTempId } : {}),
        });
      } catch (error) {
        // Not recorded: the run must not go on as if it would survive a reload.
        const rolledBack = rollbackOptimistic(error, false, 1);

        return await settleWithError(error, {
          attempt: 1,
          attempts: 0,
          cancelled: false,
          rolledBack,
        });
      }
    }

    // Undo window: the change is shown, the action waits. Cancelling now
    // takes the change back without a request.

    if (undoDelayMs > 0) {
      emit({
        type: "flow:undo-window",
        attempt: 1,
        stage: "optimistic",
        target: optimisticTarget,
        undoUntil: Date.now() + undoDelayMs,
      });

      try {
        await holdFor(undoDelayMs, controller.signal);
      } catch (error) {
        await journal(() => outbox?.finish(mutationId));
        const rolledBack = rollbackOptimistic(error, true, 1);

        return await settleWithError(error, {
          attempt: 1,
          attempts: 0,
          cancelled: true,
          rolledBack,
        });
      }

      options.onUndoEnd?.();
    }

    // Temporary ids in the input: wait for the runs that create them, and
    // send the real ids. Events from here on show the input with real ids.
    if (ids.references(input, createdTempId)) {
      try {
        input = await ids.rewrite(input, controller.signal, createdTempId);
      } catch (error) {
        const cancelled = controller.signal.aborted || isAbortError(error);
        // The run that creates the id is in the outbox: this one waits there too.
        const queued = Boolean(outbox) && !cancelled && isDependencyError(error) && error.reason === "queued";
        const keep = queued && keepsQueuedLayer();
        await journal(() => (queued ? outbox?.defer(mutationId, error, keep ? shownLayers : undefined) : outbox?.finish(mutationId)));

        if (queued) {
          emit({ type: "flow:queued", attempt: 1, stage: "error", error, target: optimisticTarget });
        }

        const rolledBack = keep ? false : rollbackOptimistic(error, cancelled, 1);
        const settled = await settleWithError(error, { attempt: 1, attempts: 0, cancelled, rolledBack });
        return queued ? { ...settled, queued: true } : settled;
      }
    }

    // Coalescing: join the input waiting to be sent for this key, or wait
    // for runs to join this one.
    let guest: Extract<CoalesceJoin, { role: "guest" }> | undefined;
    const coalesce = flow.config.coalesce;

    if (coalesce) {
      let join: CoalesceJoin;

      try {
        const key = coalesce.key ? String(coalesce.key(input)) : concurrency.key;
        join = joinCoalesced(flow.config, coalesce, key, input, {
          flowId,
          entry: { mutationId, flowName: getFlowName(flow), flowId, notBefore: Date.now(), createdAt: startedAt },
        });
      } catch (error) {
        await journal(() => outbox?.finish(mutationId));
        const rolledBack = rollbackOptimistic(error, false, 1);
        return await settleWithError(error, { attempt: 1, attempts: 0, cancelled: false, rolledBack });
      }

      if (join.role === "guest") {
        guest = join;
        // This run's change travels in the other run's entry from now on.
        const { entry } = join;
        sentMutationId = entry?.mutationId ?? mutationId;
        if (outbox && entry) {
          await journal(() => outbox.begin({ ...entry, input: join.input }));
          await journal(() => outbox.finish(mutationId));
        }
      } else {
        hostBatch = join.batch;

        try {
          input = (await waitForQuiet(flow.config, join.batch, coalesce, controller.signal)) as TInput;
        } catch (error) {
          await journal(() => outbox?.finish(mutationId));
          const rolledBack = rollbackOptimistic(error, true, 1);
          return await settleWithError(error, { attempt: 1, attempts: 0, cancelled: true, rolledBack });
        }
      }
    }

    // Phase 2: the action. Only this phase is retried and rolled back.
    let attempts = 0;
    let data!: TResult;
    let succeeded = false;
    let slot: ConcurrencySlot | undefined;

    if (!guest && concurrency.mode !== "parallel") {
      // The optimistic state is already shown; the action waits for its turn.
      slot = schedulerFor(flow.config).acquire(concurrency.mode, concurrency.key, controller.signal);
      releaseSlot = slot.release;

      try {
        await slot.ready;

        // Then the turn across tabs ("drop" took its lock in phase 1).
        if (concurrency.locks && !tabLock) {
          tabLock = await acquireLock(concurrency.locks, lockName(), { signal: controller.signal });
        }
      } catch (error) {
        slot.release();
        await journal(() => outbox?.finish(mutationId));
        const rolledBack = rollbackOptimistic(error, true, 1);

        return await settleWithError(error, {
          attempt: 1,
          attempts: 0,
          cancelled: true,
          rolledBack,
        });
      }
    }

    if (guest) {
      // Sent within another run: end as it ended.
      const outcome: CoalescedOutcome<TResult> = await guest.outcome;

      if (outcome.ok) {
        data = outcome.data;
        attempts = outcome.attempts;
      } else {
        wasQueued = outcome.queued;
        const rolledBack = rollbackOptimistic(outcome.error, outcome.cancelled, 1);
        const settled = await settleWithError(outcome.error, { attempt: 1, attempts: 0, cancelled: outcome.cancelled, rolledBack });
        return outcome.queued ? { ...settled, queued: true } : settled;
      }
    } else
      try {
        for (;;) {
          attempts += 1;
          const attempt = attempts;

          try {
            if (controller.signal.aborted) {
              throw createAbortError();
            }

            data = await runWithMiddleware(
              flow.config.middleware ?? [],
              contextFor(attempt),
              // A returned `actionFailure(...)` becomes a thrown FlowActionError here,
              // so middleware and the rest of the run see it as a failure.
              async () => {
                const callAction = () =>
                  action(input, {
                    flowId,
                    mutationId,
                    ...traceContext(),
                    attempt,
                    signal: controller.signal,
                  });
                const faults = options.faults ?? getInstalledFaultInjector();
                return unwrapActionResult(await (faults ? faults.call(getFlowName(flow), callAction, controller.signal) : callAction()));
              },
            );
            succeeded = true;
            break;
          } catch (error) {
            const cancelled = controller.signal.aborted || isAbortError(error);
            const waitMs = cancelled ? undefined : rateLimitDelay(flow.config.waitOnRateLimit, error, rateLimitWaits);

            // A rate limit with a known end: wait it out, then call again.
            if (waitMs !== undefined) {
              rateLimitWaits += 1;
              emit({ type: "flow:retrying", attempt, stage: "running", error, target: optimisticTarget });
              await delayUnlessAborted(waitMs, controller.signal);
              continue;
            }

            // Expected failures (validation, conflicts) would fail the same way again.
            if (!cancelled && attempt <= retries && !isFlowActionError(error)) {
              emit({
                type: "flow:retrying",
                attempt,
                stage: "running",
                error,
                target: optimisticTarget,
              });
              continue;
            }

            // No answer from the server (offline, a timeout): the outbox keeps
            // the run and sends it again later with the same mutation id.
            // An answer (a failure) or a cancellation ends it for good.
            const queued = Boolean(outbox) && !cancelled && isUndecided(error, options.resent === true);
            const keep = queued && keepsQueuedLayer();

            if (keep && hostBatch) {
              // Coalesced: the outbox sends the merged input, and the runs merged
              // into this one roll back, so this run's update shows all of it.
              shownLayers = replaceLayers(optimistic!, store!, flowId, input, shownLayers);
            }

            await journal(() => (queued ? outbox?.defer(mutationId, error, keep ? shownLayers : undefined) : outbox?.finish(mutationId)));

            if (createdTempId && queued) {
              // Runs that use the id wait in the outbox for this one.
              ids.queue(createdTempId);
              tempIdSettled = true;
            }

            wasQueued = queued;

            if (queued) {
              emit({
                type: "flow:queued",
                attempt,
                stage: "error",
                error,
                target: optimisticTarget,
              });
            }

            const rolledBack = keep ? false : rollbackOptimistic(error, cancelled, attempt);
            const settled = await settleWithError(error, {
              attempt,
              attempts,
              cancelled,
              rolledBack,
            });

            return queued ? { ...settled, queued: true } : settled;
          }
        }
      } finally {
        // Failed: the next run with this key may start. A success keeps the
        // turn until its result is confirmed (below), or the next run would
        // send what it read before this one's answer, such as an old version.
        if (!succeeded) {
          slot?.release();
        }
        tabLock?.release();
        tabLock = null;
      }

    // The server has the mutation: nothing to send again.
    await journal(() => outbox?.finish(mutationId));

    // The runs merged into this one succeeded with it.
    if (hostBatch) {
      settleCoalesced(hostBatch, { ok: true, data, attempts, hostFlowId: flowId });
      hostBatch = undefined;
    }

    // Runs waiting for the real id may go on now.
    if (createdTempId && flow.config.tempId) {
      try {
        ids.settle(createdTempId, flow.config.tempId.to(data, input));
      } catch (error) {
        ids.fail(createdTempId, error);
        hookErrors.push(error);
      }
      tempIdSettled = true;
    }

    // Phase 3: post-success processing. The mutation is already committed on
    // the server, so failures here are never retried and never roll back.
    let invalidations: InvalidateEntry[];
    let consistency: ConsistencyPreset | undefined;
    let redirectTo: string | undefined;

    try {
      ({ invalidations, consistency } = resolveFlowContract(flow.config, input, data));
      redirectTo = resolveRedirect(flow, input, data);

      // The server has the change: its layer becomes part of the confirmed value.
      const committed =
        layered && shownLayers.some(({ id }) => id === flowId) && optimisticTarget ? { target: optimisticTarget, done: false } : undefined;

      try {
        if (committed && store) {
          if (reconcileTarget === committed.target && reconcile?.onSuccess) {
            store.commitLayer!(committed.target, flowId, (confirmed) => reconcile.onSuccess!(confirmed, data));
            committed.done = true;
          } else if (!(reconcileTarget && reconcile?.onSuccess) && optimistic?.onSuccess) {
            store.commitLayer!(committed.target, flowId, (confirmed) => optimistic.onSuccess!(confirmed, data, input));
            committed.done = true;
          } else {
            store.commitLayer!(committed.target, flowId);
          }
        }
      } finally {
        if (store) {
          commitOtherLayers(store, shownLayers, flowId, data);
        }
      }

      if (committed?.done) {
        emit({
          type: "flow:reconciled",
          attempt: attempts,
          stage: "success",
          result: data,
          target: committed.target,
        });
      } else if (store && reconcileTarget && reconcile?.onSuccess && layered) {
        store.update(reconcileTarget, (confirmed) => reconcile.onSuccess!(confirmed, data));

        emit({
          type: "flow:reconciled",
          attempt: attempts,
          stage: "success",
          result: data,
          target: reconcileTarget,
        });
      } else if (store && reconcileTarget && reconcile?.onSuccess) {
        store.set(reconcileTarget, reconcile.onSuccess(store.get(reconcileTarget), data));

        emit({
          type: "flow:reconciled",
          attempt: attempts,
          stage: "success",
          result: data,
          target: reconcileTarget,
        });
      } else if (store && optimisticTarget && optimistic?.onSuccess) {
        store.set(optimisticTarget, optimistic.onSuccess(store.get(optimisticTarget), data, input));

        emit({
          type: "flow:reconciled",
          attempt: attempts,
          stage: "success",
          result: data,
          target: optimisticTarget,
        });
      }

      // The result is confirmed: the next run with this key may start.
      releaseSlot();

      const successContext: FlowSuccessHookContext<TInput, TResult, TMeta> = {
        ...contextFor(attempts),
        result: data,
        invalidations,
        consistency,
        redirectTo,
      };

      await flow.config.onSuccess?.(successContext);
    } catch (error) {
      return await settleWithError(error, {
        attempt: attempts,
        attempts,
        cancelled: false,
        rolledBack: false,
        data: { value: data },
      });
    }

    emit({
      type: "flow:success",
      attempt: attempts,
      stage: "success",
      result: data,
      target: reconcileTarget ?? optimisticTarget,
      invalidations,
      consistency,
      redirectTo,
    });

    const settledContext: FlowSettledHookContext<TInput, TResult, TMeta> = {
      ...contextFor(attempts),
      result: data,
      cancelled: false,
      invalidations,
      consistency,
      redirectTo,
    };

    await callHook(() => flow.config.onSettled?.(settledContext));

    return buildResult({
      status: "success",
      attempts,
      cancelled: false,
      rolledBack: false,
      data,
      invalidations,
      consistency,
      redirectTo,
    });
  } finally {
    // A run that ended before its action (skipped, failed preparation) still holds it.
    tabLock?.release();
    releaseSlot();

    // The runs merged into this one end as it ended.
    if (hostBatch) {
      settleCoalesced(hostBatch, {
        ok: false,
        error: lastError,
        cancelled: lastCancelled,
        queued: wasQueued,
        hostFlowId: flowId,
      });
    }

    // Failed, cancelled or skipped: runs that use the id cannot be saved.
    if (createdTempId && !tempIdSettled) {
      ids.fail(createdTempId, lastError ?? new Error(`The run that creates ${createdTempId} did not succeed`));
    }
    signal?.removeEventListener("abort", abortFromParent);
  }
}
