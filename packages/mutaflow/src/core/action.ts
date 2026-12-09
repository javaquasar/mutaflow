import type { ActionFailure } from "./actionFailure.js";
import type { FlowAction, FlowActionAdapter, FlowConfig } from "../types.js";

/**
 * Returns the callable behind an action or adapter. It may resolve to an `ActionFailure`.
 *
 * @deprecated since 0.8: use createFlow, which takes an action or an adapter as it is. Removed from the public API in 1.0.
 */
export function resolveFlowAction<TInput, TResult>(
  action: FlowConfig<TInput, TResult>["action"],
): FlowAction<TInput, TResult | ActionFailure<any>> {
  return typeof action === "function"
    ? action
    : action.run;
}

/**
 * @deprecated since 0.8: use createFlow, which takes an action or an adapter as it is. Removed from the public API in 1.0.
 */
export function isFlowActionAdapter<TInput, TResult>(
  action: FlowConfig<TInput, TResult>["action"],
): action is FlowActionAdapter<TInput, TResult | ActionFailure<any>> {
  return typeof action !== "function";
}
