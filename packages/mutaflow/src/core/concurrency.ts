import type { FlowConcurrency, FlowConcurrencyMode, LockManagerLike } from "../types.js";
import { defaultLockManager } from "./locks.js";

export type MutationSkipReason = "busy" | "superseded";

/**
 * A run that never reached the server because of the flow's `concurrency`:
 * `"busy"` in `"drop"` mode (a run with the same key was in flight),
 * `"superseded"` in `"latest"` mode (a newer run took its place).
 * The run ends as `cancelled`, and its optimistic state is rolled back.
 */
export class MutationSkippedError extends Error {
  readonly reason: MutationSkipReason;
  readonly key: string;

  constructor(reason: MutationSkipReason, key: string) {
    super(reason === "busy" ? "Mutation skipped: a run with the same key is in flight" : "Mutation skipped: a newer run took its place");
    this.name = "MutationSkippedError";
    this.reason = reason;
    this.key = key;
  }
}

export function isMutationSkippedError(error: unknown): error is MutationSkippedError {
  return error instanceof MutationSkippedError;
}

type Waiter = {
  resolve: () => void;
  reject: (error: unknown) => void;
};

type Lane = {
  busy: boolean;
  waiting: Waiter[];
};

export type ConcurrencySlot = {
  /** Resolves when the run may call its action; rejects when it is skipped or aborted while waiting. */
  ready: Promise<void>;
  /** Frees the lane for the next run. Call it once the action has settled. */
  release(): void;
};

const DEFAULT_KEY = "*";

function abortError(): Error {
  const error = new Error("Mutation cancelled");
  error.name = "AbortError";
  return error;
}

/**
 * Schedules the action calls of one flow. Lanes are per key; a lane runs one
 * action at a time in every mode except `"parallel"`, which does not use it.
 */
export class ConcurrencyScheduler {
  private readonly lanes = new Map<string, Lane>();

  /** Whether a run with this key would be dropped right now in `"drop"` mode. */
  isBusy(key: string): boolean {
    return this.lanes.get(key)?.busy ?? false;
  }

  acquire(mode: Exclude<FlowConcurrencyMode, "parallel">, key: string, signal?: AbortSignal): ConcurrencySlot {
    const lane = this.lanes.get(key) ?? { busy: false, waiting: [] };
    this.lanes.set(key, lane);

    // Only a run that got the lane passes it on; a skipped or aborted waiter never had it.
    let acquired = false;
    let released = false;
    const release = () => {
      if (!acquired || released) {
        return;
      }
      released = true;
      this.next(key, lane);
    };

    if (!lane.busy) {
      lane.busy = true;
      acquired = true;
      return { ready: Promise.resolve(), release };
    }

    if (mode === "drop") {
      return { ready: Promise.reject(new MutationSkippedError("busy", key)), release: () => {} };
    }

    if (mode === "latest") {
      // Only the newest waiting run is kept.
      for (const waiter of lane.waiting.splice(0)) {
        waiter.reject(new MutationSkippedError("superseded", key));
      }
    }

    let waiter!: Waiter;
    const ready = new Promise<void>((resolve, reject) => {
      waiter = {
        resolve: () => {
          acquired = true;
          resolve();
        },
        reject,
      };
    });
    lane.waiting.push(waiter);

    if (signal) {
      const onAbort = () => {
        const index = lane.waiting.indexOf(waiter);

        if (index !== -1) {
          lane.waiting.splice(index, 1);
          waiter.reject(abortError());
        }
      };

      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
        ready.then(
          () => signal.removeEventListener("abort", onAbort),
          () => signal.removeEventListener("abort", onAbort),
        );
      }
    }

    return { ready, release };
  }

  private next(key: string, lane: Lane) {
    const waiter = lane.waiting.shift();

    if (waiter) {
      // The lane stays busy and passes to the next run.
      waiter.resolve();
      return;
    }

    lane.busy = false;
    this.lanes.delete(key);
  }
}

const schedulers = new WeakMap<object, ConcurrencyScheduler>();

/** One scheduler per flow config, shared by every component and call that runs the flow. */
export function schedulerFor(config: object): ConcurrencyScheduler {
  let scheduler = schedulers.get(config);

  if (!scheduler) {
    scheduler = new ConcurrencyScheduler();
    schedulers.set(config, scheduler);
  }

  return scheduler;
}

export function resolveConcurrency<TInput>(
  concurrency: FlowConcurrency<TInput> | undefined,
  input: TInput,
): { mode: FlowConcurrencyMode; key: string; locks?: LockManagerLike } {
  if (!concurrency) {
    return { mode: "parallel", key: DEFAULT_KEY };
  }

  if (typeof concurrency === "string") {
    return { mode: concurrency, key: DEFAULT_KEY };
  }

  const key = concurrency.key ? concurrency.key(input) : DEFAULT_KEY;
  const { tabs } = concurrency;
  // "parallel" never waits, so it never needs a lock.
  const locks = tabs && concurrency.mode !== "parallel" ? (typeof tabs === "object" && tabs.locks) || defaultLockManager() : undefined;

  return { mode: concurrency.mode, key: String(key), ...(locks ? { locks } : {}) };
}
