import type { ResourceKey } from "../types.js";

/**
 * Declares a typed resource key. The key is the same string at runtime; the
 * type flows into `store.get/set/update`, `useResource`, `optimistic.*`,
 * `reconcile`, and testkit assertions.
 *
 * ```ts
 * export const todosResource = defineResource<Todo[]>("todos:list");
 *
 * store.get(todosResource);            // Todo[] | undefined
 * optimistic.insert({ target: todosResource, item: (input) => ... }); // item must return a Todo
 * ```
 */
export function defineResource<TValue>(key: string): ResourceKey<TValue> {
  return key as ResourceKey<TValue>;
}
