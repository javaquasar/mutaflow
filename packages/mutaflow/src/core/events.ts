import type {
  MutationEvent,
  MutationEventListener,
  MutationEventStore,
  MutationEventStoreOptions,
} from "../types.js";

const DEFAULT_LIMIT = 1000;

export function createMutationEventStore(options: MutationEventStoreOptions = {}): MutationEventStore {
  const limit = Math.max(0, options.limit ?? DEFAULT_LIMIT);
  const sinks = options.sinks ?? [];
  const onSinkError = options.onSinkError ?? ((error: unknown) => {
    console.error("[mutaflow] event sink failed", error);
  });

  // Replaced, never mutated, so `getEvents()` returns a stable snapshot for
  // useSyncExternalStore between emits.
  let events: MutationEvent[] = [];
  const listeners = new Set<MutationEventListener>();

  function notify() {
    for (const listener of listeners) {
      listener();
    }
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

      if (limit === 0) {
        return;
      }

      events = events.length >= limit
        ? [...events.slice(events.length - limit + 1), event]
        : [...events, event];
      notify();
    },

    getEvents() {
      return events;
    },

    clear() {
      events = [];
      notify();
    },

    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
}
