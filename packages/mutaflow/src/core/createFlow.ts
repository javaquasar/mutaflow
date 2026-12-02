import type { FlowConfig, FlowDefinition, FlowMeta } from "../types.js";

/**
 * `TState` is inferred from a typed `optimistic.target` (see `defineResource`),
 * and `TReconcileState` from a typed `reconcile.target` (defaults to `TState`).
 * With plain string targets both stay `any`, as before.
 */
export function createFlow<
  TInput,
  TResult,
  TMeta extends FlowMeta = FlowMeta,
  TState = any,
  TReconcileState = TState,
>(
  config: FlowConfig<TInput, TResult, TMeta, TState, TReconcileState>,
): FlowDefinition<TInput, TResult, TMeta, TState> {
  return {
    kind: "mutaflow.flow",
    config,
  };
}
