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
