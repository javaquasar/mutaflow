import { useSyncExternalStore } from "react";

import type { MutationEvent, MutationEventStore } from "../types.js";
import { required, useSettings } from "./MutaflowProvider.js";

/** The events of `store`, or of the `events` of the `MutaflowProvider`. */
export function useMutationEvents(store?: MutationEventStore): MutationEvent[] {
  const shared = useSettings().events;
  return useEvents(required(store ?? shared, "useMutationEvents", "events"));
}

/** Internal: `useMutationEvents` for the hooks that found the store themselves. */
export function useEvents(store: MutationEventStore): MutationEvent[] {
  return useSyncExternalStore(store.subscribe, store.getEvents, store.getEvents);
}
