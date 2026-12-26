/**
 * SWR: mutaflow flows on top of the SWR cache an app already has.
 * `createSwrStore()` is a `ResourceStore` whose resources are SWR keys, so
 * optimistic updates are layers over the cached data that survive
 * revalidation; `revalidateOnSuccess` revalidates the keys a successful run
 * invalidated.
 */
import { useEffect } from "react";
import { useSWRConfig } from "swr";

import { createResourceStore } from "./core/store.js";
import type { InvalidateEntry, MutationEvent, MutationEventStore, ResourceKey, ResourceListener, ResourceStore } from "./types.js";
import { notifyListeners } from "./core/listeners.js";

/** What SWR keeps per key. */
type SwrState = { data?: unknown; [field: string]: unknown };

/** The cache interface of SWR 2 (`Cache` in `swr`). */
export type SwrCacheLike = {
  get(key: string): SwrState | undefined;
  set(key: string, value: SwrState): void;
  delete(key: string): void;
  keys(): IterableIterator<string>;
};

/** SWR's `mutate`, bound to a cache (`useSWRConfig().mutate`). */
export type SwrMutateLike = (
  key: string,
  data?: unknown,
  options?: boolean | { revalidate?: boolean; populateCache?: boolean },
) => Promise<unknown>;

export type SwrStore = ResourceStore & {
  /**
   * The cache provider for `<SWRConfig value={{ provider: store.provider }}>`.
   * It sees every write of SWR, so data a revalidation brings becomes the
   * confirmed value and the optimistic layers are applied again on top.
   */
  provider: (parent?: SwrCacheLike) => SwrCacheLike;
  /** Gives the store SWR's `mutate` for its cache; `useSwrStore` does it. Returns a function that disconnects it. */
  connect(mutate: SwrMutateLike): () => void;
};

/**
 * A resource store over the SWR cache. Resource keys are SWR keys, which must
 * be strings here (`useSWR("/api/todos", fetcher)`).
 *
 * ```tsx
 * const store = createSwrStore();
 *
 * <SWRConfig value={{ provider: store.provider }}>
 *   <Todos />
 * </SWRConfig>
 *
 * function Todos() {
 *   useSwrStore(store); // connects the store to this SWRConfig
 *   const { data } = useSWR<Todo[]>("/api/todos", fetcher);
 *   const toggle = useFlow(toggleTodoFlow, { store }); // optimistic.target: "/api/todos"
 * }
 * ```
 */
export function createSwrStore(): SwrStore {
  let cache: SwrCacheLike = new Map<string, SwrState>();
  let mutate: SwrMutateLike | undefined;
  // The confirmed value and the layers of keys with runs in flight.
  const layers = createResourceStore();
  const tracked = new Set<string>();
  // Values this store wrote through `mutate`, so the provider does not take them for fresh data.
  const expected = new Map<string, unknown>();
  const listeners = new Map<string, Set<ResourceListener>>();

  function notify(key: string) {
    notifyListeners(listeners.get(key) ?? [], [], "SWR store");
  }

  function read(key: string) {
    return cache.get(key)?.data;
  }

  /** Shows a value for a key: through SWR's `mutate`, so components re-render. */
  function show(key: string, value: unknown) {
    if (mutate) {
      expected.set(key, value);
      void mutate(key, value, { revalidate: false }).catch((error: unknown) => {
        console.error("[mutaflow] SWR mutate failed", error);
      });
    } else {
      // Not connected yet: write the cache; components read it when they mount.
      // Marked as expected, so the provider does not take it for fresh data
      // and put the layers on top of it a second time.
      expected.set(key, value);
      cache.set(key, { ...cache.get(key), data: value });
      if (expected.get(key) === value) {
        // The provider did not see it (a plain cache, or the same data).
        expected.delete(key);
        notify(key);
      }
    }
  }

  function write(key: string) {
    const value = layers.get(key as ResourceKey<unknown>);
    if (value !== undefined || read(key) !== undefined) {
      show(key, value);
    }
  }

  /**
   * An update for a key without data yet: it waits, and applies when the data
   * lands. Applied to nothing, "add this item" would show as a list of one.
   */
  function onceLoaded<TValue>(change: (current: TValue | undefined) => TValue) {
    return (current: TValue | undefined) => (current === undefined ? current : change(current)) as TValue;
  }

  function track(key: string) {
    if (!tracked.has(key)) {
      tracked.add(key);
      layers.set(key as ResourceKey<unknown>, read(key));
    }
  }

  function untrackIfSettled(key: string) {
    if (tracked.has(key) && (layers.pendingLayers?.(key) ?? 0) === 0) {
      tracked.delete(key);
    }
  }

  const store: SwrStore = {
    provider(parent) {
      cache = parent && typeof parent.get === "function" ? parent : new Map<string, SwrState>();
      const underlying = cache;

      const wrapper: SwrCacheLike = {
        get: (key) => underlying.get(key),
        delete: (key) => underlying.delete(key),
        keys: () => underlying.keys(),
        set(key, value) {
          const changed = "data" in value && value.data !== underlying.get(key)?.data;

          if (changed && expected.has(key) && expected.get(key) === value.data) {
            expected.delete(key);
          } else if (changed && tracked.has(key)) {
            // Data from a revalidation (or the app's own mutate): the layers go on top again.
            layers.set(key as ResourceKey<unknown>, value.data);
            const view = layers.get(key as ResourceKey<unknown>);
            underlying.set(key, { ...value, data: view });
            notify(key);
            return;
          }

          underlying.set(key, value);
          if (changed) {
            notify(key);
          }
        },
      };
      cache = wrapper;
      return wrapper;
    },

    connect(next) {
      mutate = next;
      return () => {
        if (mutate === next) {
          mutate = undefined;
        }
      };
    },

    register(key, initialValue) {
      if (read(key) === undefined) {
        show(key, initialValue);
      }
    },

    has(key) {
      return tracked.has(key) || cache.get(key) !== undefined;
    },

    get(key) {
      return read(key) as never;
    },

    set(key, value) {
      if (tracked.has(key)) {
        layers.set(key, value);
        write(key);
        return layers.get(key) as never;
      }

      show(key, value);
      return value;
    },

    update(key, updater) {
      if (tracked.has(key)) {
        layers.update(key, updater);
        write(key);
        return layers.get(key) as never;
      }

      const value = updater(read(key) as never);
      show(key, value);
      return value;
    },

    getConfirmed(key) {
      return (tracked.has(key) ? layers.getConfirmed!(key) : read(key)) as never;
    },

    pendingLayers(key) {
      return tracked.has(key) ? layers.pendingLayers!(key) : 0;
    },

    addLayer(key, id, apply) {
      const isNew = !tracked.has(key);
      track(key);

      try {
        layers.addLayer!(key, id, onceLoaded(apply));
      } catch (error) {
        if (isNew) {
          untrackIfSettled(key);
        }
        throw error;
      }

      write(key);
    },

    removeLayer(key, id) {
      if (!tracked.has(key) || !layers.removeLayer!(key, id)) {
        return false;
      }

      write(key);
      untrackIfSettled(key);
      return true;
    },

    commitLayer(key, id, then) {
      if (!tracked.has(key) || !layers.commitLayer!(key, id, then && onceLoaded(then))) {
        return false;
      }

      write(key);
      untrackIfSettled(key);
      return true;
    },

    subscribe(key, listener) {
      const set = listeners.get(key) ?? new Set<ResourceListener>();
      set.add(listener);
      listeners.set(key, set);
      return () => {
        set.delete(listener);
      };
    },

    snapshot() {
      return Object.fromEntries([...cache.keys()].map((key) => [key, read(key)]));
    },
  };

  return store;
}

/** Connects a store from `createSwrStore` to the `mutate` of the nearest `SWRConfig`. */
export function useSwrStore(store: SwrStore): void {
  const { mutate } = useSWRConfig();
  useEffect(() => store.connect(mutate as SwrMutateLike), [store, mutate]);
}

export type RevalidateOnSuccessOptions = {
  /** The SWR key an invalidation revalidates, or nothing to skip it. Default: a tag's value; paths are skipped. */
  key?: (entry: InvalidateEntry) => string | undefined;
  /** Only runs of this page: skip events another tab passed on. Default: false. */
  localOnly?: boolean;
};

/**
 * Revalidates the SWR keys each successful run invalidated, from its
 * contract (`invalidate`, `consistency`). Returns a function that stops it.
 *
 * ```ts
 * const { mutate } = useSWRConfig();
 * useEffect(() => revalidateOnSuccess(events, mutate), [mutate]);
 * ```
 */
export function revalidateOnSuccess(
  events: MutationEventStore,
  mutate: SwrMutateLike,
  options: RevalidateOnSuccessOptions = {},
): () => void {
  const toKey = options.key ?? ((entry: InvalidateEntry) => (entry.kind === "tag" ? entry.value : undefined));
  let last: MutationEvent | undefined = events.getEvents().at(-1);

  return events.subscribe(() => {
    const all = events.getEvents();
    const fresh = all.slice((last ? all.lastIndexOf(last) : -1) + 1);
    last = all.at(-1);

    for (const event of fresh) {
      if (event.type !== "flow:success" || (options.localOnly && event.origin)) {
        continue;
      }

      const keys = new Set((event.invalidations ?? []).map(toKey).filter((key): key is string => Boolean(key)));
      for (const key of keys) {
        void mutate(key).catch((error: unknown) => {
          console.error("[mutaflow] SWR revalidation failed", error);
        });
      }
    }
  });
}
