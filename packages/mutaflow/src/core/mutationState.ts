import { isMutationSkippedError } from "./concurrency.js";
import { getFlowName } from "./runFlow.js";
import type { FlowDefinition, FlowMeta, MutationEvent } from "../types.js";

export type MutationRunStatus = "pending" | "success" | "error" | "cancelled";

export type MutationRunSummary<TInput, TResult> = {
  flowId: string;
  status: MutationRunStatus;
  input: TInput;
  /** Present when the run succeeded. */
  result?: TResult;
  /** Present when the run failed or was cancelled. */
  error?: unknown;
  startedAt: number;
  /**
   * For a flow with `undo`: when the undo window ends. Until then the action
   * has not been called, and cancelling the run takes the change back.
   */
  undoUntil?: number;
  /** Whether the run is in its undo window now: cancelling it takes the change back without a request. */
  undoable: boolean;
  /** Set once the run has ended. */
  settledAt?: number;
  /** The run failed without an answer from the server, and its outbox sends it again later. */
  queued?: boolean;
  /** Set for a run of another tab, passed on by `createTabSync`: the id of that tab. */
  origin?: string;
};

export type MutationState<TInput, TResult> = {
  /** Whether a run is in flight, including runs waiting for their turn (see `concurrency`). */
  pending: boolean;
  /** The runs in flight, oldest first. */
  pendingRuns: MutationRunSummary<TInput, TResult>[];
  /**
   * The run that ended last. Runs skipped by `concurrency` (`drop`, `latest`)
   * are left out: they never reached the server, and a newer run took over.
   */
  latest?: MutationRunSummary<TInput, TResult>;
};

export type MutationStateFilter<TInput> = {
  /**
   * Only runs with this concurrency key, e.g. one todo's id. The flow must
   * declare `concurrency: { mode, key }`; otherwise use `match`.
   */
  key?: string | number;
  /** Only runs whose input matches. */
  match?: (input: TInput) => boolean;
};

function isTerminal(event: MutationEvent) {
  return event.type === "flow:success" || event.type === "flow:error" || event.type === "flow:cancelled";
}

function filterFor<TInput, TResult, TMeta extends FlowMeta>(
  flow: FlowDefinition<TInput, TResult, TMeta, any>,
  filter: MutationStateFilter<TInput>,
): (input: TInput) => boolean {
  const { key, match } = filter;

  if (key === undefined) {
    return match ?? (() => true);
  }

  const concurrency = flow.config.concurrency;
  const keyOf = typeof concurrency === "object" ? concurrency.key : undefined;

  if (!keyOf) {
    throw new Error("useMutationState: `key` needs a flow with `concurrency: { mode, key }`. Pass `match` to filter by input instead.");
  }

  const wanted = String(key);
  return (input) => String(keyOf(input)) === wanted && (match ? match(input) : true);
}

/**
 * Summarizes the runs of one flow from its mutation events: which runs are in
 * flight, and how the last one ended. `useMutationState` is this function over
 * a live event store.
 *
 * The store keeps the last 1000 events by default; a run whose events were
 * dropped from the store is not reported.
 */
export function getMutationState<TInput, TResult, TMeta extends FlowMeta = FlowMeta>(
  events: readonly MutationEvent[],
  flow: FlowDefinition<TInput, TResult, TMeta, any>,
  filter: MutationStateFilter<TInput> = {},
  /**
   * The time `undoable` is computed for; the current time when left out. The
   * clock is read only when a run has an undo window, so rendering runs
   * without one never calls `Date.now()` (which Next.js refuses while
   * prerendering with `cacheComponents`).
   */
  now?: number,
): MutationState<TInput, TResult> {
  const flowName = getFlowName(flow);
  const matches = filterFor(flow, filter);
  const runs = new Map<string, MutationRunSummary<TInput, TResult>>();
  let latest: MutationRunSummary<TInput, TResult> | undefined;

  for (const event of events) {
    // Events carry the flow name, so give flows that share an event store
    // distinct names (`name`, or a named action function).
    if (event.flowName !== flowName) {
      continue;
    }

    const input = event.input as TInput;
    let run = runs.get(event.flowId);

    if (!run) {
      if (!matches(input)) {
        continue;
      }

      run = {
        flowId: event.flowId,
        status: "pending",
        input,
        startedAt: event.timestamp,
        undoable: false,
        ...(event.origin ? { origin: event.origin } : {}),
      };
      runs.set(event.flowId, run);
    }

    // The outbox sends a queued run again under its flow id: it is pending again.
    if (event.type === "flow:start" && run.settledAt !== undefined) {
      run.status = "pending";
      run.startedAt = event.timestamp;
      delete run.settledAt;
      delete run.result;
      delete run.error;
      delete run.queued;
    }

    if (event.type === "flow:queued") {
      run.queued = true;
    }

    if (event.type === "flow:undo-window" && event.undoUntil !== undefined) {
      run.undoUntil = event.undoUntil;
      now ??= Date.now();
      run.undoable = event.undoUntil > now;
    }

    if (!isTerminal(event)) {
      continue;
    }

    run.settledAt = event.timestamp;
    run.undoable = false;

    if (event.type === "flow:success") {
      run.status = "success";
      run.result = event.result as TResult;
    } else {
      run.status = event.type === "flow:error" ? "error" : "cancelled";
      run.error = event.error;
    }

    if (!isMutationSkippedError(event.error)) {
      latest = run;
    }
  }

  const pendingRuns = [...runs.values()].filter((run) => run.status === "pending");

  return {
    pending: pendingRuns.length > 0,
    pendingRuns,
    // A run sent again by the outbox is pending, not the run that ended last.
    ...(latest && latest.status !== "pending" ? { latest } : {}),
  };
}
