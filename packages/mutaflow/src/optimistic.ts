import type { OptimisticConfig, OptimisticUpdate, ResourceKey } from "./types.js";

/**
 * What the helpers return: an optimistic config without `onSuccess`.
 * Leaving out the result-dependent callback keeps the helpers from feeding a
 * result type into `createFlow`, so the flow result is still inferred from the action.
 */
export type OptimisticPatch<TInput, TState> = Pick<OptimisticConfig<TInput, unknown, TState>, "target" | "apply" | "rollback">;

/**
 * `target` is optional: it is needed with a resource store (`useFlow`), but not
 * with `useOptimisticFlow`, where React owns the optimistic state.
 * A typed target (`defineResource<Todo[]>(...)`) fixes `TItem` to `Todo`.
 */
type InsertConfig<TInput, TItem> = {
  target?: ResourceKey<TItem[]>;
  item: (input: TInput) => TItem;
  position?: "start" | "end";
};

type UpdateConfig<TInput, TItem> = {
  target?: ResourceKey<TItem[]>;
  match: (item: TItem, input: TInput) => boolean;
  update: (item: TItem, input: TInput) => TItem;
};

type RemoveConfig<TInput, TItem> = {
  target?: ResourceKey<TItem[]>;
  match: (item: TItem, input: TInput) => boolean;
};

type ReplaceConfig<TInput, TItem> = {
  target?: ResourceKey<TItem[]>;
  match: (item: TItem, input: TInput) => boolean;
  replace: (item: TItem, input: TInput) => TItem;
};

// The current value may still be missing at runtime (an unregistered store
// resource), so the helpers keep treating anything that is not an array as empty.
function toArray<TItem>(current: TItem[] | undefined): TItem[] {
  return Array.isArray(current) ? [...current] : [];
}

export const optimistic = {
  /**
   * An update of one more resource, for `optimistic.also`. `apply` gets the
   * value of the target, typed by it, and the resource it is called for.
   */
  patch<TState>(
    target: ResourceKey<TState>,
    apply: (current: TState, target: string) => TState,
  ): OptimisticUpdate & { target: ResourceKey<TState> } {
    return { target, apply: (current, _input, resource) => apply(current, resource ?? target) };
  },

  insert<TInput, TItem>(config: InsertConfig<TInput, TItem>): OptimisticPatch<TInput, TItem[]> {
    return {
      target: config.target,
      apply: (current, input) => {
        const items = toArray(current);
        const nextItem = config.item(input);

        return config.position === "start" ? [nextItem, ...items] : [...items, nextItem];
      },
    };
  },

  update<TInput, TItem>(config: UpdateConfig<TInput, TItem>): OptimisticPatch<TInput, TItem[]> {
    return {
      target: config.target,
      apply: (current, input) => toArray(current).map((item) => (config.match(item, input) ? config.update(item, input) : item)),
    };
  },

  remove<TInput, TItem>(config: RemoveConfig<TInput, TItem>): OptimisticPatch<TInput, TItem[]> {
    return {
      target: config.target,
      apply: (current, input) => toArray(current).filter((item) => !config.match(item, input)),
    };
  },

  replace<TInput, TItem>(config: ReplaceConfig<TInput, TItem>): OptimisticPatch<TInput, TItem[]> {
    return {
      target: config.target,
      apply: (current, input) => toArray(current).map((item) => (config.match(item, input) ? config.replace(item, input) : item)),
    };
  },
};
