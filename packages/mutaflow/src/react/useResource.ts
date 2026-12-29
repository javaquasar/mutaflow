import { useSyncExternalStore } from "react";

import type { ResourceKey, ResourceStore } from "../types.js";
import { required, useSettings } from "./MutaflowProvider.js";

/**
 * Reads a resource from the store and re-renders when it changes.
 * Without `store`, it reads the store of the `MutaflowProvider`.
 * With a typed key (`defineResource<Todo[]>(...)`) the value is typed as well.
 */
export function useResource<TValue>(target: ResourceKey<TValue>, store?: ResourceStore): TValue | undefined {
  const shared = useSettings().store;
  const source = required(store ?? shared, "useResource", "store");

  return useSyncExternalStore(
    (listener) => source.subscribe(target, listener),
    () => source.get(target),
    () => source.get(target),
  );
}
