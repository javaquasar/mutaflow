import type { MutationEvent, MutationEventListener, MutationEventStore, MutationEventStoreOptions } from "../types.js";
import { notifyListeners } from "./listeners.js";

const DEFAULT_LIMIT = 1000;

export function createMutationEventStore(options: MutationEventStoreOptions = {}): MutationEventStore {
  const limit = Math.max(0, options.limit ?? DEFAULT_LIMIT);
  const sinks = options.sinks ?? [];
  const onSinkError =
    options.onSinkError ??
    ((error: unknown) => {
      console.error("[mutaflow] event sink failed", error);
    });

  // Replaced, never mutated, so `getEvents()` returns a stable snapshot for
  // useSyncExternalStore between emits.
  let events: MutationEvent[] = [];
  const listeners = new Set<MutationEventListener>();

  function notify() {
    notifyListeners(listeners, [], "event store");
  }

  function append(event: MutationEvent) {
    if (limit === 0) {
      return;
    }

    events = events.length >= limit ? [...events.slice(events.length - limit + 1), event] : [...events, event];
    notify();
  }

  return {
    emit(event) {
      for (const sink of sinks) {
        try {
          sink(event);
        } catch (error) {
          try {
            onSinkError(error, event);
          } catch {
            // A failing error reporter must not break the flow either.
          }
        }
      }

      append(event);
    },

    ingest(event) {
      append(event);
    },

    getEvents() {
      return events;
    },

    clear() {
      events = [];
      notify();
    },

    traceparent(flowId) {
      for (const sink of sinks) {
        try {
          const value = sink.traceparent?.(flowId);

          if (value) {
            return value;
          }
        } catch {
          // Tracing must not break the flow.
        }
      }

      return undefined;
    },

    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
}
