import type { ConsistencyPreset, FlowContract, InvalidateEntry, ResolvedFlowContract } from "../types.js";
import type { ActionFailure } from "./actionFailure.js";

/**
 * Declares the cache effects of a mutation once, in a module that both the
 * server action and the client flow can import (no "use client" / "use server").
 *
 * - On the server, `withFlowContract` from `mutaflow/next/server` executes it.
 * - On the client, spread it into `createFlow` so events, devtools and tests
 *   report exactly the invalidations that the server applied.
 */
export function defineFlowContract<TInput, TResult>(contract: FlowContract<TInput, TResult>): FlowContract<TInput, TResult> {
  return contract;
}

export function mergeInvalidations(directInvalidations: InvalidateEntry[], consistency: ConsistencyPreset | undefined): InvalidateEntry[] {
  const merged = [...directInvalidations, ...(consistency?.invalidations ?? [])];
  const seen = new Set<string>();

  return merged.filter((entry) => {
    const key = `${entry.kind}:${entry.value}`;

    if (seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}

/**
 * Resolves `invalidate` and `consistency` for a finished mutation into the
 * deduplicated list of invalidations and the consistency preset.
 * The same function is used by `runFlow` on the client and by
 * `withFlowContract` on the server, so both sides always agree.
 */
export function resolveFlowContract<TInput, TResult>(
  contract: FlowContract<TInput, TResult>,
  input: TInput,
  result: TResult,
): ResolvedFlowContract {
  const context = { input, result };
  const { invalidate, consistency: consistencyConfig } = contract;

  const directInvalidations = typeof invalidate === "function" ? invalidate(context) : (invalidate ?? []);
  const consistency = typeof consistencyConfig === "function" ? consistencyConfig(context) : consistencyConfig;

  return {
    invalidations: mergeInvalidations(directInvalidations, consistency),
    consistency,
  };
}

/** Resolves `invalidateOnFailure` for a failure of the handler into a deduplicated list. */
export function resolveFailureInvalidations<TInput, TResult>(
  contract: FlowContract<TInput, TResult>,
  input: TInput,
  failure: ActionFailure<TInput>,
): InvalidateEntry[] {
  const { invalidateOnFailure } = contract;
  const entries = typeof invalidateOnFailure === "function" ? invalidateOnFailure({ input, failure }) : (invalidateOnFailure ?? []);
  return mergeInvalidations(entries, undefined);
}
