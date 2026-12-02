import type { ActionFailure } from "./actionFailure.js";
import type { FlowAction, FlowActionAdapter, FlowConfig } from "../types.js";

/** Returns the callable behind an action or adapter. It may resolve to an `ActionFailure`. */
export function resolveFlowAction<TInput, TResult>(
  action: FlowConfig<TInput, TResult>["action"],
): FlowAction<TInput, TResult | ActionFailure<any>> {
  return typeof action === "function"
    ? action
    : action.run;
}

export function isFlowActionAdapter<TInput, TResult>(
  action: FlowConfig<TInput, TResult>["action"],
): action is FlowActionAdapter<TInput, TResult | ActionFailure<any>> {
  return typeof action !== "function";
}
