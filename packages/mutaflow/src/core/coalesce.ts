import type { FlowCoalesce, FlowJournalEntry } from "../types.js";

/** How the run that sent the coalesced input ended, for the runs merged into it. */
export type CoalescedOutcome<TResult> =
  | { ok: true; data: TResult; attempts: number; hostFlowId: string }
  | { ok: false; error: unknown; cancelled: boolean; queued: boolean; hostFlowId: string };

type Batch = {
  key: string;
  input: unknown;
  open: boolean;
  /** The outbox entry of the host run, rewritten with the merged input. */
  entry?: Omit<FlowJournalEntry, "input">;
  hostFlowId: string;
  guests: Array<(outcome: CoalescedOutcome<unknown>) => void>;
  /** Restarts the quiet period after a run joins. */
  poke: () => void;
};

export type CoalesceJoin =
  | { role: "host"; batch: Batch }
  | { role: "guest"; outcome: Promise<CoalescedOutcome<any>>; input: unknown; entry?: Omit<FlowJournalEntry, "input"> };

const coalescers = new WeakMap<object, Map<string, Batch>>();

function abortError(): Error {
  const error = new Error("Mutation cancelled");
  error.name = "AbortError";
  return error;
}

/**
 * Joins the open batch of the key as a guest (its input is merged into the
 * host's), or opens one as the host.
 */
export function joinCoalesced(
  config: object,
  coalesce: FlowCoalesce<any>,
  key: string,
  input: unknown,
  host: { flowId: string; entry?: Omit<FlowJournalEntry, "input"> },
): CoalesceJoin {
  let batches = coalescers.get(config);

  if (!batches) {
    batches = new Map();
    coalescers.set(config, batches);
  }

  const open = batches.get(key);

  if (open?.open) {
    open.input = coalesce.merge(open.input, input);
    open.poke();
    const outcome = new Promise<CoalescedOutcome<any>>((resolve) => open.guests.push(resolve));
    return { role: "guest", outcome, input: open.input, ...(open.entry ? { entry: open.entry } : {}) };
  }

  const batch: Batch = {
    key,
    input,
    open: true,
    hostFlowId: host.flowId,
    ...(host.entry ? { entry: host.entry } : {}),
    guests: [],
    poke: () => {},
  };
  batches.set(key, batch);
  return { role: "host", batch };
}

/**
 * Holds the host until no run joined for `delayMs` (at most `maxWaitMs`),
 * then closes the batch and returns the merged input.
 */
export function waitForQuiet(config: object, batch: Batch, coalesce: FlowCoalesce<any>, signal: AbortSignal): Promise<unknown> {
  const delayMs = coalesce.delayMs ?? 0;
  const deadline = coalesce.maxWaitMs === undefined ? Infinity : Date.now() + coalesce.maxWaitMs;

  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;

    const close = () => {
      if (!batch.open) {
        return;
      }

      batch.open = false;
      if (timer) clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      const batches = coalescers.get(config);
      if (batches?.get(batch.key) === batch) {
        batches.delete(batch.key);
      }
    };

    const schedule = () => {
      if (timer) clearTimeout(timer);
      const wait = Math.max(0, Math.min(delayMs, deadline - Date.now()));
      timer = setTimeout(() => {
        close();
        resolve(batch.input);
      }, wait);
    };

    const onAbort = () => {
      close();
      reject(abortError());
    };

    if (signal.aborted) {
      onAbort();
      return;
    }

    signal.addEventListener("abort", onAbort, { once: true });
    batch.poke = schedule;
    schedule();
  });
}

/** Tells the runs merged into the batch how the host ended. */
export function settleCoalesced(batch: Batch, outcome: CoalescedOutcome<unknown>) {
  batch.open = false;
  const guests = batch.guests.splice(0);

  for (const guest of guests) {
    guest(outcome);
  }
}
