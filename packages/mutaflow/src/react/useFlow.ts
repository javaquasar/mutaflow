import { useEffect, useRef, useState } from "react";

import { runFlow } from "../core/runFlow.js";
import type {
  FlowDefinition,
  FlowRunCallbacks,
  FlowMeta,
  FlowRunOptions,
  FlowRunResult,
  FlowStage,
  UseFlowOptions,
  UseFlowResult,
  UseFlowRunOptions,
} from "../types.js";
import { useFlowSettings } from "./MutaflowProvider.js";

function defaultFlowId() {
  return `flow_${Math.random().toString(36).slice(2, 10)}`;
}

export type FlowExecutor<TInput, TResult, TMeta extends FlowMeta = FlowMeta> = (
  input: TInput,
  runOptions: FlowRunOptions<TMeta>,
) => Promise<FlowRunResult<TResult, TMeta>>;

export type FlowControllerConfig<TInput, TResult, TMeta extends FlowMeta = FlowMeta> = {
  /** Replaces the default `runFlow(flow, input, runOptions)` call. */
  execute?: FlowExecutor<TInput, TResult, TMeta>;
  /** Whether a run starts in the "optimistic" stage. */
  optimistic?: boolean;
};

export function useFlow<TInput, TResult, TMeta extends FlowMeta = FlowMeta>(
  flow: FlowDefinition<TInput, TResult, TMeta>,
  options: UseFlowOptions<TMeta> & FlowRunCallbacks<TInput, TResult, TMeta> = {},
): UseFlowResult<TInput, TResult, TMeta> {
  return useFlowController(flow, useFlowSettings(flow, options));
}

/**
 * Shared state machine behind `useFlow` and `useOptimisticFlow`.
 * Internal: not exported from `mutaflow/react`.
 */
export function useFlowController<TInput, TResult, TMeta extends FlowMeta = FlowMeta>(
  flow: FlowDefinition<TInput, TResult, TMeta>,
  options: UseFlowOptions<TMeta> & FlowRunCallbacks<TInput, TResult, TMeta>,
  config: FlowControllerConfig<TInput, TResult, TMeta> = {},
): UseFlowResult<TInput, TResult, TMeta> {
  const controllersRef = useRef(new Map<string, AbortController>());
  const mountedRef = useRef(false);
  // The callbacks of the latest render, so a run that ends later calls the current ones.
  const callbacksRef = useRef<FlowRunCallbacks<TInput, TResult, TMeta>>(options);
  const cancelOnUnmountRef = useRef(options.cancelOnUnmount);
  // Bumped by reset() so that runs started before the reset cannot write state afterwards.
  const generationRef = useRef(0);
  const currentFlowIdRef = useRef<string | null>(null);
  const [stage, setStage] = useState<FlowStage>("idle");
  const [error, setError] = useState<unknown>(null);
  const [lastResult, setLastResult] = useState<TResult | null>(null);
  const [activeFlowIds, setActiveFlowIds] = useState<string[]>([]);
  const [currentFlowId, setCurrentFlowId] = useState<string | null>(null);

  useEffect(() => {
    callbacksRef.current = options;
    cancelOnUnmountRef.current = options.cancelOnUnmount;
  });

  useEffect(() => {
    const controllers = controllersRef.current;
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      // The user made the change and went on: the runs in flight finish without
      // the component, with their retries and invalidations.
      if (cancelOnUnmountRef.current) {
        for (const controller of controllers.values()) {
          controller.abort();
        }
        controllers.clear();
      }
    };
  }, []);

  async function run(
    input: TInput,
    runOptions: UseFlowRunOptions<TMeta> & FlowRunCallbacks<TInput, TResult, TMeta> = {},
  ): Promise<FlowRunResult<TResult, TMeta>> {
    const generation = generationRef.current;
    const flowId = runOptions.flowId ?? options.generateFlowId?.() ?? defaultFlowId();
    const controller = new AbortController();
    const isCurrentGeneration = () => generationRef.current === generation;

    controllersRef.current.set(flowId, controller);
    currentFlowIdRef.current = flowId;
    setError(null);
    setActiveFlowIds((current) => [...current, flowId]);
    setCurrentFlowId(flowId);
    const startsOptimistic = config.optimistic ?? Boolean(options.store && (flow.config.optimistic?.apply || flow.config.optimistic?.also));
    setStage(startsOptimistic ? "optimistic" : "running");

    let result: FlowRunResult<TResult, TMeta>;

    try {
      const execute: FlowExecutor<TInput, TResult, TMeta> =
        config.execute ?? ((flowInput, flowOptions) => runFlow(flow, flowInput, flowOptions));

      result = await execute(input, {
        store: options.store,
        events: options.events,
        flowId,
        retries: runOptions.retries ?? options.retries,
        ...(options.outbox ? { outbox: options.outbox } : {}),
        ...(options.faults ? { faults: options.faults } : {}),
        signal: controller.signal,
        meta: runOptions.meta ?? options.meta,
      });
    } catch (caughtError) {
      if (isCurrentGeneration()) {
        setError(caughtError);
        setStage("error");
      }
      throw caughtError;
    } finally {
      if (controllersRef.current.get(flowId) === controller) {
        controllersRef.current.delete(flowId);
      }

      if (isCurrentGeneration()) {
        setActiveFlowIds((current) => current.filter((id) => id !== flowId));
      }
    }

    if (!isCurrentGeneration()) {
      return result;
    }

    switch (result.status) {
      case "cancelled":
        setError(result.error ?? null);
        setStage("cancelled");
        break;
      case "error":
        setError(result.error);
        setStage(result.rolledBack ? "rolled_back" : "error");
        break;
      default:
        setLastResult(result.data ?? null);
        setStage("success");
    }

    if (mountedRef.current) {
      await settleCallbacks(callbacksRef.current, input, result);
      await settleCallbacks(runOptions, input, result);
    }

    return result;
  }

  async function settleCallbacks(
    callbacks: FlowRunCallbacks<TInput, TResult, TMeta>,
    input: TInput,
    result: FlowRunResult<TResult, TMeta>,
  ) {
    const { onSuccess, onError, onSettled } = callbacks;
    const calls: [string, (() => unknown) | undefined][] = [
      ["onSuccess", result.status === "success" && onSuccess ? () => onSuccess(result.data, input, result) : undefined],
      [
        "onError",
        result.status === "error" && onError
          ? () => onError(result.error, input, result as typeof result & { status: "error" })
          : undefined,
      ],
      ["onSettled", onSettled && (() => onSettled(result, input))],
    ];

    for (const [name, call] of calls) {
      try {
        await call?.();
      } catch (callbackError) {
        console.error(`[mutaflow] ${flow.config.name ?? "flow"}: ${name} threw`, callbackError);
      }
    }
  }

  function cancel(flowId?: string) {
    const targetFlowId = flowId ?? currentFlowIdRef.current;

    if (!targetFlowId) {
      return;
    }

    controllersRef.current.get(targetFlowId)?.abort();
  }

  function cancelAll() {
    for (const controller of controllersRef.current.values()) {
      controller.abort();
    }
  }

  function reset() {
    generationRef.current += 1;
    cancelAll();
    controllersRef.current.clear();
    currentFlowIdRef.current = null;
    setStage("idle");
    setError(null);
    setLastResult(null);
    setCurrentFlowId(null);
    setActiveFlowIds([]);
  }

  return {
    run,
    cancel,
    cancelAll,
    pending: activeFlowIds.length > 0,
    activeCount: activeFlowIds.length,
    activeFlowIds,
    currentFlowId,
    stage,
    error,
    lastResult,
    reset,
    flow,
  };
}
