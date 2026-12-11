import type { FlowConfig, FlowDefinition, FlowMeta } from "../types.js";

/** Hooks of 0.x that 1.0 removed, and what replaces each. */
const REMOVED_HOOKS = [
  ["afterSuccess", "onSuccess"],
  ["afterError", "onError"],
] as const;

/**
 * `TState` is inferred from a typed `optimistic.target` (see `defineResource`),
 * and `TReconcileState` from a typed `reconcile.target` (defaults to `TState`).
 * With plain string targets both stay `any`, as before.
 */
export function createFlow<TInput, TResult, TMeta extends FlowMeta = FlowMeta, TState = any, TReconcileState = TState>(
  config: FlowConfig<TInput, TResult, TMeta, TState, TReconcileState>,
): FlowDefinition<TInput, TResult, TMeta, TState> {
  // Removed in 1.0. A config from JavaScript, or built apart from the call,
  // gets past the types, and the hook would silently never run.
  for (const [removed, replacement] of REMOVED_HOOKS) {
    if (removed in config) {
      throw new TypeError(`createFlow: \`${removed}\` was removed in 1.0; use \`${replacement}\`, which gets the same context.`);
    }
  }

  return {
    kind: "mutaflow.flow",
    config,
  };
}
