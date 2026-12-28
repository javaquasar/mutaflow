import type { OptimisticConfig, ResourceKey, ResourceStore } from "../types.js";

/** Where a run shows its update: a layer of a store resource. */
export type AppliedLayer = {
  target: string;
  id: string;
  /** `onSuccess` of an update from `optimistic.also`. */
  onSuccess?: (current: unknown, result: unknown) => unknown;
};

type AnyOptimistic = OptimisticConfig<any, any, any>;

function hasLayers(store: ResourceStore) {
  return Boolean(store.addLayer && store.removeLayer && store.commitLayer);
}

/** Whether the main update (`target` and `apply`) is a layer. A custom `rollback` writes the store itself. */
function mainLayerTarget(optimistic: AnyOptimistic, store: ResourceStore): string | undefined {
  return optimistic.apply && !optimistic.rollback && hasLayers(store) ? optimistic.target : undefined;
}

/**
 * Shows the update of a run on every resource it changes. The layers of the
 * run that are there already, e.g. from an outbox, are replaced in place.
 * Throws if one of the updates throws, and then shows none that is new.
 */
export function addLayers(optimistic: AnyOptimistic, store: ResourceStore, flowId: string, input: unknown): AppliedLayer[] {
  const applied: AppliedLayer[] = [];

  try {
    const mainTarget = mainLayerTarget(optimistic, store);

    if (mainTarget) {
      store.addLayer!(mainTarget as ResourceKey<unknown>, flowId, (current, target = mainTarget) =>
        optimistic.apply!(current, input, target),
      );
      applied.push({ target: mainTarget, id: flowId });
    }

    const others = optimistic.also?.(input) ?? [];

    if (others.length > 0 && !hasLayers(store)) {
      throw new TypeError("optimistic.also needs a store with layers (addLayer, removeLayer, commitLayer).");
    }

    others.forEach((update, index) => {
      const { target: otherTarget, apply, onSuccess } = update;

      if (!otherTarget || !apply) {
        throw new TypeError("Each update of optimistic.also needs a `target` and `apply`.");
      }

      // Its own id: two updates of one run may change the same resource.
      const id = `${flowId}#${index + 1}`;
      // A resource that is not loaded has nothing to change.
      store.addLayer!(otherTarget as ResourceKey<unknown>, id, (current, target = otherTarget) =>
        current === undefined ? current : apply.call(update, current, input, target),
      );
      applied.push({
        target: otherTarget,
        id,
        ...(onSuccess
          ? {
              onSuccess: (current, result) => (current === undefined ? current : onSuccess.call(update, current, result, input)),
            }
          : {}),
      });
    });
  } catch (error) {
    removeLayers(store, applied);
    throw error;
  }

  return applied;
}

/**
 * `addLayers` for a run that shows an update already, with another input: a
 * merged one, or one with real ids. Takes away what the new input does not change.
 */
export function replaceLayers(
  optimistic: AnyOptimistic,
  store: ResourceStore,
  flowId: string,
  input: unknown,
  previous: readonly AppliedLayer[],
): AppliedLayer[] {
  const layers = addLayers(optimistic, store, flowId, input);
  const isShown = (old: AppliedLayer) => layers.some(({ target, id }) => target === old.target && id === old.id);
  removeLayers(
    store,
    previous.filter((old) => !isShown(old)),
  );
  return layers;
}

/** Takes the update of a run back. Returns whether there was anything to take back. */
export function removeLayers(store: ResourceStore, layers: readonly AppliedLayer[]): boolean {
  let removed = false;

  for (const { target, id } of layers) {
    removed = store.removeLayer!(target, id) || removed;
  }

  return removed;
}

/** Makes the updates of `optimistic.also` part of the confirmed values. */
export function commitOtherLayers(store: ResourceStore, layers: readonly AppliedLayer[], flowId: string, result: unknown) {
  const errors: unknown[] = [];

  for (const { target, id, onSuccess } of layers) {
    if (id !== flowId) {
      try {
        store.commitLayer!(target, id, onSuccess && ((current) => onSuccess(current, result)));
      } catch (error) {
        // The others are confirmed too: a layer left behind would never go away.
        errors.push(error);
      }
    }
  }

  if (errors.length > 0) {
    throw errors[0];
  }
}
