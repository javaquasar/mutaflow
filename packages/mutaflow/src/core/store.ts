import type { LayeredResourceStore, ResourceKey, ResourceListener } from "../types.js";
import { notifyListeners } from "./listeners.js";

type Layer = { id: string; apply: (value: unknown) => unknown };

type Entry = {
  /** The value the server confirmed (or the app set). */
  base: unknown;
  /** Optimistic updates of runs in flight, oldest first. */
  layers: Layer[];
  /** `base` with the layers applied: what `get` returns. Kept for stable references. */
  view: unknown;
};

/**
 * A store of resources for optimistic updates outside React state.
 *
 * Each resource has a confirmed value and, on top of it, the optimistic
 * updates of the runs in flight, as layers. `get` returns the value with the
 * layers applied. `set` replaces the confirmed value, e.g. with fresh data
 * from the server, and the layers are applied again on top: an update that is
 * still on its way is not lost when a refetch lands. A run that fails removes
 * only its own layer; a run that succeeds folds its layer into the confirmed
 * value.
 */
export function createResourceStore(initialState: Record<string, unknown> = {}): LayeredResourceStore {
  const entries = new Map<string, Entry>(
    Object.entries(initialState).map(([key, value]) => [key, { base: value, layers: [], view: value }]),
  );
  const listeners = new Map<string, Set<ResourceListener>>();

  function emit(target: string) {
    const targetListeners = listeners.get(target);

    if (!targetListeners) {
      return;
    }

    notifyListeners(targetListeners, [], "resource store");
  }

  function entryOf(target: string): Entry {
    let entry = entries.get(target);

    if (!entry) {
      entry = { base: undefined, layers: [], view: undefined };
      entries.set(target, entry);
    }

    return entry;
  }

  /** Applies the layers again; a layer that no longer applies (it throws) is skipped. */
  function recompute(target: string, entry: Entry) {
    let value = entry.base;

    for (const layer of entry.layers) {
      try {
        value = layer.apply(value);
      } catch {
        // E.g. the item it changes is gone from the fresh data.
      }
    }

    entry.view = value;
    emit(target);
  }

  return {
    register<TValue>(target: ResourceKey<TValue>, initialValue: TValue) {
      if (!entries.has(target)) {
        entries.set(target, { base: initialValue, layers: [], view: initialValue });
      }
    },

    has(target: string) {
      return entries.has(target);
    },

    get<TValue>(target: ResourceKey<TValue>) {
      return entries.get(target)?.view as TValue | undefined;
    },

    set<TValue>(target: ResourceKey<TValue>, value: TValue) {
      const entry = entryOf(target);
      entry.base = value;
      recompute(target, entry);
      return entry.view as TValue;
    },

    update<TValue>(target: ResourceKey<TValue>, updater: (current: TValue | undefined) => TValue) {
      const entry = entryOf(target);
      entry.base = updater(entry.base as TValue | undefined);
      recompute(target, entry);
      return entry.view as TValue;
    },

    getConfirmed<TValue>(target: ResourceKey<TValue>) {
      return entries.get(target)?.base as TValue | undefined;
    },

    pendingLayers(target: string) {
      return entries.get(target)?.layers.length ?? 0;
    },

    addLayer<TValue>(target: ResourceKey<TValue>, id: string, apply: (current: TValue | undefined) => TValue) {
      const entry = entryOf(target);
      // Throws like a direct update would, and then adds nothing.
      const index = entry.layers.findIndex((layer) => layer.id === id);

      if (index >= 0) {
        // The run already has a layer, e.g. one an outbox restored after a
        // reload: replace it where it is, so the order of the runs stays.
        const layers = [...entry.layers];
        layers[index] = { id, apply: apply as Layer["apply"] };
        let value = entry.base;
        for (const layer of layers) {
          if (layer.id === id) {
            // Throws like a direct update would, and then changes nothing.
            value = apply(value as TValue | undefined);
            continue;
          }

          try {
            value = layer.apply(value);
          } catch {
            // A layer that no longer applies is skipped, as in `recompute`.
          }
        }
        entry.layers = layers;
        entry.view = value;
        emit(target);
        return;
      }

      const view = apply(entry.view as TValue | undefined);
      entry.layers.push({ id, apply: apply as Layer["apply"] });
      entry.view = view;
      emit(target);
    },

    removeLayer(target: string, id: string) {
      const entry = entries.get(target);
      const index = entry?.layers.findIndex((layer) => layer.id === id) ?? -1;

      if (!entry || index < 0) {
        return false;
      }

      entry.layers.splice(index, 1);
      recompute(target, entry);
      return true;
    },

    commitLayer<TValue>(target: ResourceKey<TValue>, id: string, then?: (confirmed: TValue | undefined) => TValue) {
      const entry = entries.get(target);
      const index = entry?.layers.findIndex((layer) => layer.id === id) ?? -1;

      if (!entry || index < 0) {
        return false;
      }

      const [layer] = entry.layers.splice(index, 1);

      try {
        try {
          entry.base = layer!.apply(entry.base);
        } catch {
          // The layer no longer applies to the confirmed value: keep the value.
        }

        if (then) {
          entry.base = then(entry.base as TValue | undefined);
        }
      } finally {
        recompute(target, entry);
      }

      return true;
    },

    subscribe(target: string, listener: ResourceListener) {
      const targetListeners = listeners.get(target) ?? new Set<ResourceListener>();
      targetListeners.add(listener);
      listeners.set(target, targetListeners);

      return () => {
        const currentListeners = listeners.get(target);

        if (!currentListeners) {
          return;
        }

        currentListeners.delete(listener);

        if (currentListeners.size === 0) {
          listeners.delete(target);
        }
      };
    },

    snapshot() {
      return Object.fromEntries([...entries.entries()].map(([key, entry]) => [key, entry.view]));
    },
  };
}
