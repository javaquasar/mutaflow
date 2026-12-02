import { isFlowActionError } from "./core/actionFailure.js";
import { serializeMutationEvent } from "./core/serialize.js";
import type { MutationEvent, MutationEventSink } from "./types.js";

/*
 * Structural subset of the Sentry SDK, so mutaflow does not depend on it.
 * `import * as Sentry from "@sentry/nextjs"` (or any other Sentry SDK) fits.
 */
export type SentryBreadcrumbLike = {
  type?: string;
  category?: string;
  message?: string;
  level?: "debug" | "info" | "warning" | "error";
  data?: { [key: string]: unknown };
  timestamp?: number;
};

export type SentryCaptureContextLike = {
  tags?: { [key: string]: string | number | boolean };
  extra?: { [key: string]: unknown };
};

export interface SentryLike {
  addBreadcrumb(breadcrumb: SentryBreadcrumbLike): unknown;
  captureException(exception: unknown, captureContext?: SentryCaptureContextLike): unknown;
}

export type SentrySinkOptions = {
  sentry: SentryLike;
  /** Add a breadcrumb for every event. Defaults to `true`. */
  breadcrumbs?: boolean;
  /**
   * Decide which `flow:error` events are captured as Sentry issues.
   * Defaults to every `flow:error` except expected failures returned by the
   * action (`actionFailure(...)` / `FlowActionError`), which still get a breadcrumb.
   * `true` captures those too.
   * Cancellations are never captured.
   */
  captureError?: boolean | ((event: MutationEvent) => boolean);
};

function breadcrumbLevel(event: MutationEvent): SentryBreadcrumbLike["level"] {
  switch (event.type) {
    case "flow:error":
      return "error";
    case "flow:retrying":
    case "flow:rolled-back":
    case "flow:cancelled":
      return "warning";
    default:
      return "info";
  }
}

function errorMessage(error: unknown): string | undefined {
  if (error === undefined) {
    return undefined;
  }

  return error instanceof Error ? error.message : String(error);
}

/**
 * Adds a breadcrumb per event and captures failed runs as Sentry issues,
 * tagged with the flow name and stage. `input` and `result` are not sent.
 *
 * ```ts
 * import * as Sentry from "@sentry/nextjs";
 * const events = createMutationEventStore({ sinks: [createSentrySink({ sentry: Sentry })] });
 * ```
 */
export function createSentrySink(options: SentrySinkOptions): MutationEventSink {
  const { sentry, breadcrumbs = true, captureError } = options;

  return (event) => {
    if (breadcrumbs) {
      const data: { [key: string]: unknown } = {
        flowId: event.flowId,
        attempt: event.attempt,
        stage: event.stage,
      };

      if (event.target !== undefined) data.target = event.target;
      if (event.durationMs !== undefined) data.durationMs = event.durationMs;
      const message = errorMessage(event.error);
      if (message !== undefined) data.error = message;

      sentry.addBreadcrumb({
        type: event.type === "flow:error" ? "error" : "default",
        category: "mutaflow",
        message: `${event.flowName} ${event.type}`,
        level: breadcrumbLevel(event),
        data,
        timestamp: event.timestamp / 1000,
      });
    }

    if (event.type !== "flow:error") {
      return;
    }

    const shouldCapture = typeof captureError === "function"
      ? captureError(event)
      : captureError ?? !isFlowActionError(event.error);

    if (!shouldCapture) {
      return;
    }

    sentry.captureException(event.error ?? new Error(`${event.flowName} failed`), {
      tags: {
        "mutaflow.flow": event.flowName,
        "mutaflow.stage": event.stage,
      },
      extra: {
        mutaflowEvent: serializeMutationEvent(event, { includeStack: false }),
      },
    });
  };
}
