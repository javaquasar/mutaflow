import { useSyncExternalStore } from "react";

import type { ResourceKey, ResourceStore } from "../types.js";

/**
 * Reads a resource from the store and re-renders when it changes.
 * With a typed key (`defineResource<Todo[]>(...)`) the value is typed as well.
 */
export function useResource<TValue>(
  target: ResourceKey<TValue>,
  store: ResourceStore,
): TValue | undefined {
  return useSyncExternalStore(
    (listener) => store.subscribe(target, listener),
    () => store.get(target),
    () => store.get(target),
  );
}
