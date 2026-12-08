import { useCallback, useSyncExternalStore } from "react";

import { defaultIdRegistry, type IdRegistry } from "../core/tempIds.js";

/**
 * The real id of an item created with a temporary id, once the server created
 * it; until then the temporary id. Re-renders when the real id arrives, e.g.
 * to switch a link from `/todos/tmp_…` to `/todos/42`.
 */
export function useResolvedId(id: string, ids: IdRegistry = defaultIdRegistry): string {
  const subscribe = useCallback((listener: () => void) => ids.subscribe(listener), [ids]);
  const read = useCallback(() => ids.resolve(id), [ids, id]);
  return useSyncExternalStore(subscribe, read, read);
}
