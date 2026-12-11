import type { MutationEvent, MutationEventSink } from "./types.js";

/*
 * Structural subsets of the `@opentelemetry/api` types, so mutaflow does not
 * depend on it. A real `Tracer` from `trace.getTracer(...)` fits `OtelTracerLike`.
 */
export type OtelAttributeValue =
  string | number | boolean | Array<string | null | undefined> | Array<number | null | undefined> | Array<boolean | null | undefined>;

export type OtelAttributes = { [key: string]: OtelAttributeValue | undefined };

/** `SpanContext` from `@opentelemetry/api`. */
export type OtelSpanContext = {
  traceId: string;
  spanId: string;
  traceFlags: number;
  isRemote?: boolean;
};

export type OtelLink = { context: OtelSpanContext; attributes?: OtelAttributes };

export type OtelSpanOptions = { attributes?: OtelAttributes; startTime?: number; links?: OtelLink[] };

export interface OtelSpanLike {
  /** Optional here; real spans have it. Needed to send the trace to the server. */
  spanContext?(): OtelSpanContext;
  setAttributes(attributes: OtelAttributes): unknown;
  addEvent(name: string, attributes?: OtelAttributes, startTime?: number): unknown;
  setStatus(status: { code: number; message?: string }): unknown;
  recordException(exception: Error | string, time?: number): unknown;
  end(endTime?: number): void;
}

export interface OtelTracerLike {
  /** `context` is an OpenTelemetry `Context`, passed only with `continueTrace` on the server. */
  startSpan(name: string, options?: OtelSpanOptions, context?: unknown): OtelSpanLike;
  /**
   * Optional. When present, server spans use it, so spans started inside the
   * action (database calls, fetches) become children of the mutation span.
   */
  startActiveSpan?<F extends (span: OtelSpanLike) => unknown>(name: string, options: OtelSpanOptions, fn: F): ReturnType<F>;
}

/** `trace` from `@opentelemetry/api`: only the two functions used here. */
export interface OtelTraceApiLike {
  setSpanContext(context: any, spanContext: OtelSpanContext): any;
  setSpan(context: any, span: any): any;
}

/** `context` from `@opentelemetry/api`: only the two functions used here. */
export interface OtelContextApiLike {
  active(): any;
  with(context: any, fn: () => any): any;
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

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const INVALID_TRACE_ID = "0".repeat(32);
const INVALID_SPAN_ID = "0".repeat(16);

/** Formats a span context as a W3C `traceparent` header value. */
export function formatTraceparent(spanContext: OtelSpanContext): string | undefined {
  const { traceId, spanId, traceFlags } = spanContext;

  if (traceId === INVALID_TRACE_ID || spanId === INVALID_SPAN_ID || !/^[0-9a-f]{32}$/.test(traceId) || !/^[0-9a-f]{16}$/.test(spanId)) {
    return undefined;
  }

  return `00-${traceId}-${spanId}-${(traceFlags & 0xff).toString(16).padStart(2, "0")}`;
}

/** Parses a W3C `traceparent` (version 00). Returns `undefined` for anything else. */
export function parseTraceparent(value: unknown): OtelSpanContext | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const match = TRACEPARENT.exec(value);

  if (!match || match[1] === INVALID_TRACE_ID || match[2] === INVALID_SPAN_ID) {
    return undefined;
  }

  return { traceId: match[1]!, spanId: match[2]!, traceFlags: parseInt(match[3]!, 16), isRemote: true };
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
export function createOpenTelemetrySink(options: OpenTelemetrySinkOptions): MutationEventSink & {
  traceparent: (flowId: string) => string | undefined;
} {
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

  const sink = (event: MutationEvent) => {
    // A run that fails before `flow:start` (in `beforeRun`) still gets a span.
    const span = spans.get(event.flowId) ?? startSpan(event);

    if (!isTerminal(event)) {
      if (event.type !== "flow:start") {
        span.addEvent(
          event.type,
          compact({
            "mutaflow.attempt": event.attempt,
            "mutaflow.stage": event.stage,
            "mutaflow.target": event.target,
            "mutaflow.error.message": errorMessage(event.error),
          }),
          event.timestamp,
        );
      }

      return;
    }

    spans.delete(event.flowId);

    span.setAttributes(
      compact({
        "mutaflow.status": event.type === "flow:success" ? "success" : event.type === "flow:error" ? "error" : "cancelled",
        "mutaflow.stage": event.stage,
        "mutaflow.attempts": event.attempt,
        "mutaflow.duration_ms": event.durationMs,
        "mutaflow.invalidations": event.invalidations?.map((entry) => `${entry.kind}:${entry.value}`),
        "mutaflow.consistency": event.consistency?.strategy,
        "mutaflow.redirect_to": event.redirectTo,
      }),
    );

    if (event.type === "flow:error") {
      const message = errorMessage(event.error);
      span.recordException(event.error instanceof Error ? event.error : (message ?? "Unknown error"), event.timestamp);
      span.setStatus({ code: STATUS_ERROR, ...(message ? { message } : {}) });
    }

    span.end(event.timestamp);
  };

  return Object.assign(sink, {
    // Read by the flow when it calls the action, so the server span can
    // continue this trace.
    traceparent(flowId: string) {
      const spanContext = spans.get(flowId)?.spanContext?.();
      return spanContext ? formatTraceparent(spanContext) : undefined;
    },
  });
}
