/**
 * TanStack Query: mutaflow flows on top of the query cache an app already
 * has. `createQueryCacheStore(queryClient)` is a `ResourceStore` whose
 * resources are queries, so optimistic updates are layers over the cached
 * data that survive refetches; `invalidateQueriesOnSuccess` turns the
 * invalidations of successful runs into `invalidateQueries` calls.
 *
 * The types are structural: this module does not import `@tanstack/query-core`,
 * and works with `QueryClient` 5 from any of its framework packages.
 */
import { createResourceStore } from "./core/store.js";
import type { InvalidateEntry, LayeredResourceStore, MutationEvent, MutationEventStore, ResourceKey, ResourceListener } from "./types.js";

/** A TanStack Query key. */
export type QueryKeyLike = readonly unknown[];

/** The part of a TanStack Query `Query` this module reads. */
type QueryLike = { queryKey: QueryKeyLike; queryHash: string; state: { data: unknown } };

/** The part of the `QueryCache` notifications this module reads. */
type QueryCacheEventLike = { type: string; query: QueryLike; action?: { type: string } };

/** The part of a TanStack Query `QueryClient` (v5) this module uses. */
export type QueryClientLike = {
  getQueryData(queryKey: QueryKeyLike): unknown;
  setQueryData(queryKey: QueryKeyLike, updater: unknown): unknown;
  invalidateQueries(filters?: { queryKey?: QueryKeyLike; exact?: boolean }): Promise<void>;
  getQueryCache(): {
    subscribe(listener: (event: QueryCacheEventLike) => void): () => void;
    find(filters: { queryKey: QueryKeyLike; exact?: boolean }): QueryLike | undefined;
  };
};

/**
 * The resource key of a query, for `optimistic.target`, `useResource` and
 * the store: `queryTarget(["todos"])` is `"todos"`, and a longer key is kept
 * as JSON, `queryTarget(["todos", "t1"])` is `'["todos","t1"]'`.
 */
export function queryTarget<TValue = unknown>(queryKey: QueryKeyLike): ResourceKey<TValue> {
  return (
    queryKey.length === 1 && typeof queryKey[0] === "string" && !queryKey[0].startsWith("[") ? queryKey[0] : JSON.stringify(queryKey)
  ) as ResourceKey<TValue>;
}

/** The query key of a resource key: the reverse of `queryTarget`. */
export function queryKeyOf(target: string): QueryKeyLike {
  if (target.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(target);
      if (Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // Not JSON: a plain key.
    }
  }

  return [target];
}

/**
 * A resource store over the query cache. Each resource is a query: the
 * confirmed value is the cached data, and the optimistic updates of runs in
 * flight are layers over it. The cache holds the data with the layers
 * applied, so `useQuery` shows the optimistic state; when a refetch lands,
 * its data becomes the confirmed value and the layers are applied again on
 * top, so a change that is still on its way is not lost. For a query that
 * has no data yet, an update waits and shows when the data lands.
 *
 * ```ts
 * const store = createQueryCacheStore(queryClient);
 * const toggleTodo = createFlow({
 *   name: "toggleTodo",
 *   action: toggleTodoAction,
 *   optimistic: {
 *     target: queryTarget<Todo[]>(["todos"]),
 *     apply: (todos, input) => todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)),
 *   },
 *   invalidate: [{ kind: "tag", value: "todos" }],
 * });
 * const toggle = useFlow(toggleTodo, { store, events });
 * ```
 */
export function createQueryCacheStore(queryClient: QueryClientLike): LayeredResourceStore & { dispose(): void } {
  // Keeps the confirmed value and the layers of queries with runs in flight.
  const layers = createResourceStore();
  const tracked = new Set<string>();
  let writing = false;

  function write(target: string) {
    writing = true;
    try {
      queryClient.setQueryData(queryKeyOf(target), () => layers.get(target as ResourceKey<unknown>));
    } finally {
      writing = false;
    }
  }

  /** Starts tracking a query: its cached data becomes the confirmed value. */
  function track(target: string) {
    if (!tracked.has(target)) {
      tracked.add(target);
      layers.set(target as ResourceKey<unknown>, queryClient.getQueryData(queryKeyOf(target)));
    }
  }

  /**
   * An update for a query without data yet: it waits, and applies when the
   * data lands. Applied to nothing, "add this item" would become a list of one
   * that the query takes for its data, and with a `staleTime` never loads.
   */
  function onceLoaded<TValue>(change: (current: TValue | undefined) => TValue) {
    return (current: TValue | undefined) => (current === undefined ? current : change(current)) as TValue;
  }

  function untrackIfSettled(target: string) {
    if (tracked.has(target) && layers.pendingLayers(target) === 0) {
      tracked.delete(target);
    }
  }

  const stopCache = queryClient.getQueryCache().subscribe((event) => {
    if (writing) {
      return;
    }

    const target = queryTarget(event.query.queryKey);
    const fetched = event.type === "updated" && event.action?.type === "success";
    // The first data of a query may also be restored, e.g. by a persister.
    // Later on, "setState" can be a cancelled fetch going back to what it
    // showed, with the layers in it: not fresh data.
    const restored =
      (event.type === "added" || (event.type === "updated" && event.action?.type === "setState")) &&
      event.query.state.data !== undefined &&
      layers.getConfirmed(target as ResourceKey<unknown>) === undefined;

    if (tracked.has(target) && (fetched || restored)) {
      // Fresh data from the server (or the app): the layers go on top again.
      layers.set(target as ResourceKey<unknown>, event.query.state.data);
      write(target);
    }
  });

  return {
    register(target, initialValue) {
      if (queryClient.getQueryData(queryKeyOf(target)) === undefined) {
        queryClient.setQueryData(queryKeyOf(target), () => initialValue);
      }
    },

    has(target) {
      return tracked.has(target) || queryClient.getQueryCache().find({ queryKey: queryKeyOf(target), exact: true }) !== undefined;
    },

    get(target) {
      return queryClient.getQueryData(queryKeyOf(target)) as never;
    },

    set(target, value) {
      if (tracked.has(target)) {
        layers.set(target, value);
        write(target);
        return layers.get(target) as never;
      }

      queryClient.setQueryData(queryKeyOf(target), () => value);
      return value;
    },

    update(target, updater) {
      if (tracked.has(target)) {
        layers.update(target, updater);
        write(target);
        return layers.get(target) as never;
      }

      const value = updater(queryClient.getQueryData(queryKeyOf(target)) as never);
      queryClient.setQueryData(queryKeyOf(target), () => value);
      return value;
    },

    getConfirmed(target) {
      return (tracked.has(target) ? layers.getConfirmed(target) : queryClient.getQueryData(queryKeyOf(target))) as never;
    },

    pendingLayers(target) {
      return tracked.has(target) ? layers.pendingLayers(target) : 0;
    },

    addLayer(target, id, apply) {
      const isNew = !tracked.has(target);
      track(target);

      try {
        layers.addLayer(target, id, onceLoaded(apply));
      } catch (error) {
        if (isNew) {
          untrackIfSettled(target);
        }
        throw error;
      }

      write(target);
    },

    removeLayer(target, id) {
      if (!tracked.has(target) || !layers.removeLayer(target, id)) {
        return false;
      }

      write(target);
      untrackIfSettled(target);
      return true;
    },

    commitLayer(target, id, then) {
      if (!tracked.has(target) || !layers.commitLayer(target, id, then && onceLoaded(then))) {
        return false;
      }

      write(target);
      untrackIfSettled(target);
      return true;
    },

    subscribe(target, listener: ResourceListener) {
      const queryKey = JSON.stringify(queryKeyOf(target));
      return queryClient.getQueryCache().subscribe((event) => {
        if (event.type === "updated" && JSON.stringify(event.query.queryKey) === queryKey) {
          listener();
        }
      });
    },

    snapshot() {
      return Object.fromEntries([...tracked].map((target) => [target, layers.get(target as ResourceKey<unknown>)]));
    },

    /** Stops following the query cache. */
    dispose() {
      stopCache();
    },
  };
}

export type InvalidateQueriesOptions = {
  /**
   * The query key an invalidation refreshes, or nothing to skip it. Default:
   * a tag's value split at dots (`"todos.byId.t1"` → `["todos", "byId", "t1"]`),
   * which TanStack Query matches as a prefix; paths are skipped.
   */
  queryKey?: (entry: InvalidateEntry) => QueryKeyLike | undefined;
  /** Only runs of this page: skip events another tab passed on. Default: false. */
  localOnly?: boolean;
};

/** The default mapping: tags to query keys split at dots; paths are not queries. */
export function tagQueryKey(entry: InvalidateEntry): QueryKeyLike | undefined {
  return entry.kind === "tag" ? entry.value.split(".") : undefined;
}

/**
 * Invalidates the queries of each successful run: the invalidations its
 * contract declares (`invalidate`, `consistency`) become `invalidateQueries`
 * calls, so the screen refetches what the mutation changed. Returns a
 * function that stops it.
 *
 * ```ts
 * invalidateQueriesOnSuccess(events, queryClient);
 * ```
 */
export function invalidateQueriesOnSuccess(
  events: MutationEventStore,
  queryClient: Pick<QueryClientLike, "invalidateQueries">,
  options: InvalidateQueriesOptions = {},
): () => void {
  const toKey = options.queryKey ?? tagQueryKey;
  let last: MutationEvent | undefined = events.getEvents().at(-1);

  return events.subscribe(() => {
    const all = events.getEvents();
    // The log drops its oldest events at its limit, so find the new ones
    // after the last event seen, not by count.
    const index = last ? all.lastIndexOf(last) : -1;
    const fresh = all.slice(index + 1);
    last = all.at(-1);

    for (const event of fresh) {
      if (event.type !== "flow:success" || (options.localOnly && event.origin)) {
        continue;
      }

      const keys = new Map<string, QueryKeyLike>();
      for (const entry of event.invalidations ?? []) {
        const queryKey = toKey(entry);
        if (queryKey) {
          keys.set(JSON.stringify(queryKey), queryKey);
        }
      }

      for (const queryKey of keys.values()) {
        void queryClient.invalidateQueries({ queryKey }).catch((error: unknown) => {
          console.error("[mutaflow] invalidateQueries failed", error);
        });
      }
    }
  });
}
