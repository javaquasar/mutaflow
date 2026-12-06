import type { MutationEvent, MutationEventSink } from "./types.js";

/*
 * Structural subsets of the `@opentelemetry/api` types, so mutaflow does not
 * depend on it. A real `Tracer` from `trace.getTracer(...)` fits `OtelTracerLike`.
 */
export type OtelAttributeValue =
  | string
  | number
  | boolean
  | Array<string | null | undefined>
  | Array<number | null | undefined>
  | Array<boolean | null | undefined>;

export type OtelAttributes = { [key: string]: OtelAttributeValue | undefined };

export interface OtelSpanLike {
  setAttributes(attributes: OtelAttributes): unknown;
  addEvent(name: string, attributes?: OtelAttributes, startTime?: number): unknown;
  setStatus(status: { code: number; message?: string }): unknown;
  recordException(exception: Error | string, time?: number): unknown;
  end(endTime?: number): void;
}

export interface OtelTracerLike {
  startSpan(name: string, options?: { attributes?: OtelAttributes; startTime?: number }): OtelSpanLike;
  /**
   * Optional. When present, server spans use it, so spans started inside the
   * action (database calls, fetches) become children of the mutation span.
   */
  startActiveSpan?<F extends (span: OtelSpanLike) => unknown>(
    name: string,
    options: { attributes?: OtelAttributes },
    fn: F,
  ): ReturnType<F>;
}

export type OpenTelemetrySinkOptions = {
  tracer: OtelTracerLike;
  /** Span name. Defaults to `mutaflow <flowName>`. */
  spanName?: (event: MutationEvent) => string;
  /** Extra attributes for the span, read from the first event of the run. */
  attributes?: (event: MutationEvent) => OtelAttributes;
};

// SpanStatusCode.ERROR from @opentelemetry/api.
const STATUS_ERROR = 2;

function isTerminal(event: MutationEvent) {
  return event.type === "flow:success" || event.type === "flow:error" || event.type === "flow:cancelled";
}

function errorMessage(error: unknown): string | undefined {
  if (error === undefined) {
    return undefined;
  }

  if (error instanceof Error) {
    return error.message;
  }

  return typeof error === "string" ? error : String(error);
}

function compact(attributes: OtelAttributes): OtelAttributes {
  const output: OtelAttributes = {};

  for (const [key, value] of Object.entries(attributes)) {
    if (value !== undefined) {
      output[key] = value;
    }
  }

  return output;
}

/**
 * Records each flow run as one span. Intermediate events (optimistic update,
 * retries, rollback, reconcile) become span events. The span ends with the run
 * and carries its status, attempts, duration and invalidations.
 * `input` and `result` are not recorded; add what you need through `attributes`.
 *
 * ```ts
 * const events = createMutationEventStore({
 *   sinks: [createOpenTelemetrySink({ tracer: trace.getTracer("app") })],
 * });
 * ```
 */
export function createOpenTelemetrySink(options: OpenTelemetrySinkOptions): MutationEventSink {
  const { tracer } = options;
  const spans = new Map<string, OtelSpanLike>();

  function startSpan(event: MutationEvent): OtelSpanLike {
    const span = tracer.startSpan(options.spanName?.(event) ?? `mutaflow ${event.flowName}`, {
      startTime: event.timestamp,
      attributes: compact({
        "mutaflow.flow.name": event.flowName,
        "mutaflow.flow.id": event.flowId,
        "mutaflow.target": event.target,
        ...options.attributes?.(event),
      }),
    });

    spans.set(event.flowId, span);
    return span;
  }

  return (event) => {
    // A run that fails before `flow:start` (in `beforeRun`) still gets a span.
    const span = spans.get(event.flowId) ?? startSpan(event);

    if (!isTerminal(event)) {
      if (event.type !== "flow:start") {
        span.addEvent(event.type, compact({
          "mutaflow.attempt": event.attempt,
          "mutaflow.stage": event.stage,
          "mutaflow.target": event.target,
          "mutaflow.error.message": errorMessage(event.error),
        }), event.timestamp);
      }

      return;
    }

    spans.delete(event.flowId);

    span.setAttributes(compact({
      "mutaflow.status": event.type === "flow:success" ? "success" : event.type === "flow:error" ? "error" : "cancelled",
      "mutaflow.stage": event.stage,
      "mutaflow.attempts": event.attempt,
      "mutaflow.duration_ms": event.durationMs,
      "mutaflow.invalidations": event.invalidations?.map((entry) => `${entry.kind}:${entry.value}`),
      "mutaflow.consistency": event.consistency?.strategy,
      "mutaflow.redirect_to": event.redirectTo,
    }));

    if (event.type === "flow:error") {
      const message = errorMessage(event.error);
      span.recordException(event.error instanceof Error ? event.error : message ?? "Unknown error", event.timestamp);
      span.setStatus({ code: STATUS_ERROR, ...(message ? { message } : {}) });
    }

    span.end(event.timestamp);
  };
}
