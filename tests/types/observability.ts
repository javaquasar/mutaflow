// Type-level tests: the real SDK objects must fit the structural types that
// mutaflow/otel and mutaflow/sentry accept, so neither SDK is a dependency.
import { trace } from "@opentelemetry/api";
import * as Sentry from "@sentry/core";
import { createMutationEventStore, serializeMutationEvent, type MutationEventSink } from "mutaflow";
import { createOpenTelemetrySink } from "mutaflow/otel";
import { createSentrySink } from "mutaflow/sentry";

const otelSink: MutationEventSink = createOpenTelemetrySink({
  tracer: trace.getTracer("mutaflow-type-test"),
  attributes: (event) => ({ "app.flow": event.flowName }),
});

const sentrySink: MutationEventSink = createSentrySink({
  sentry: Sentry,
  captureError: (event) => event.stage !== "cancelled",
});

const events = createMutationEventStore({
  limit: 200,
  sinks: [otelSink, sentrySink, (event) => console.log(serializeMutationEvent(event))],
  onSinkError: (error, event) => console.warn(error, event.flowId),
});

// @ts-expect-error the tracer must be able to start spans
createOpenTelemetrySink({ tracer: {} });

// @ts-expect-error the Sentry client must be able to capture exceptions
createSentrySink({ sentry: { addBreadcrumb() {} } });

export { events };

// A real tracer records server actions too, and the testkit recorder fits the cache bindings.
import { createNextCacheRecorder } from "@mutaflow/testkit";
import { defineFlowContract } from "mutaflow";
import { withFlowContract, type NextCacheBindings } from "mutaflow/next/server";

const cache = createNextCacheRecorder();
const next15Cache: NextCacheBindings = createNextCacheRecorder({ updateTag: false }).bindings;
const tracedAction = withFlowContract(
  defineFlowContract<{ title: string }, { id: string }>({ invalidate: [] }),
  async (input: { title: string }) => ({ id: input.title }),
  cache.bindings,
  { tracer: trace.getTracer("mutaflow-type-test"), name: "createTodo" },
);
void tracedAction;
void next15Cache;

// @ts-expect-error the tracer must be able to start spans
withFlowContract(defineFlowContract({}), async () => "ok", cache.bindings, { tracer: {} });

// The browser span continues on the server: the real `trace` and `context`
// APIs fit `continueTrace`, and the sink exposes the run's traceparent.
import { context as otelContext } from "@opentelemetry/api";
import { createOpenTelemetrySink as createSink, formatTraceparent, parseTraceparent } from "mutaflow/otel";

const continued = withFlowContract(
  defineFlowContract<{ title: string }, { id: string }>({ invalidate: [] }),
  async (input: { title: string }) => ({ id: input.title }),
  cache.bindings,
  { tracer: trace.getTracer("mutaflow-type-test"), continueTrace: { trace, context: otelContext } },
);
export const callContinued = () => continued({ title: "a" }, { flowId: "f", mutationId: "m", traceparent: "00-…", attempt: 1 });

const tracingSink = createSink({ tracer: trace.getTracer("mutaflow-type-test") });
export const runTraceparent: string | undefined = tracingSink.traceparent("flow_1");
export const parsed = parseTraceparent("00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01");
export const formatted: string | undefined = parsed && formatTraceparent(parsed);

// @ts-expect-error continueTrace needs both APIs
withFlowContract(defineFlowContract({}), async () => "ok", cache.bindings, { continueTrace: { trace } });
