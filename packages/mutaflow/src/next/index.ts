export {
  createNextSafeActionAdapter,
  createServerActionAdapter,
  isNextSafeActionError,
  NextSafeActionError,
} from "./adapters.js";

import type { ConsistencyPreset, InvalidateEntry } from "../types.js";

type BuilderResult = {
  kind: "tag" | "path";
  value: string;
};

// Every property access adds a segment, so nested segments are builders too
// (`tags.todos.byId(id)`). Previously they were typed as `unknown`.
interface BuilderSegments {
  readonly [segment: string]: BuilderProxy;
}

type BuilderProxy = ((...args: unknown[]) => BuilderResult) & {
  readonly kind: "tag" | "path";
  readonly value: string;
} & BuilderSegments;

export type InvalidationRegistryShape = Record<string, unknown>;

const reservedBuilderKeys = new Set(["then", "catch", "finally", "$$typeof", "asymmetricMatch"]);

function createBuilder(kind: "tag" | "path", segments: string[] = []): BuilderProxy {
  const buildValue = (nextSegments: string[]): BuilderResult => ({
    kind,
    value: kind === "tag" ? nextSegments.join(".") : `/${nextSegments.join("/")}`,
  });

  const callable = (...args: unknown[]) => buildValue([
    ...segments,
    ...args.map((arg) => String(arg)),
  ]);

  return new Proxy(callable as BuilderProxy, {
    get(_target, property: string | symbol) {
      if (property === "value") {
        return buildValue(segments).value;
      }

      if (property === "kind") {
        return kind;
      }

      if (property === Symbol.toPrimitive) {
        return () => buildValue(segments).value;
      }

      if (property === "toJSON") {
        return () => buildValue(segments);
      }

      // Symbols and protocol keys must not turn into new path segments:
      // a `then` function would make every builder look like a Promise
      // (so `await tags.todos` would never settle), and `$$typeof` is probed by React.
      if (typeof property === "symbol" || reservedBuilderKeys.has(property)) {
        return undefined;
      }

      return createBuilder(kind, [...segments, property]);
    },
    apply(_target, _thisArg, args: unknown[]) {
      return buildValue([
        ...segments,
        ...args.map((arg) => String(arg)),
      ]);
    },
  });
}

function normalizeInvalidations(entries: Array<InvalidateEntry | undefined> = []): InvalidateEntry[] {
  return entries.filter((entry): entry is InvalidateEntry => Boolean(entry));
}

function createConsistencyPreset(
  strategy: ConsistencyPreset["strategy"],
  options: {
    tags?: InvalidateEntry[];
    paths?: InvalidateEntry[];
    invalidate?: InvalidateEntry[];
    readYourOwnWrites?: boolean;
  } = {},
): ConsistencyPreset {
  return {
    strategy,
    readYourOwnWrites: options.readYourOwnWrites ?? strategy === "immediate",
    invalidations: normalizeInvalidations([
      ...(options.invalidate ?? []),
      ...(options.tags ?? []),
      ...(options.paths ?? []),
    ]),
  };
}

export const tags = createBuilder("tag");
export const paths = createBuilder("path");

export const consistency = {
  immediate(options: { tags?: InvalidateEntry[]; paths?: InvalidateEntry[]; invalidate?: InvalidateEntry[] } = {}) {
    return createConsistencyPreset("immediate", {
      ...options,
      readYourOwnWrites: true,
    });
  },
  staleWhileRevalidate(options: { tags?: InvalidateEntry[]; paths?: InvalidateEntry[]; invalidate?: InvalidateEntry[] } = {}) {
    return createConsistencyPreset("stale-while-revalidate", {
      ...options,
      readYourOwnWrites: false,
    });
  },
  manual(options: { tags?: InvalidateEntry[]; paths?: InvalidateEntry[]; invalidate?: InvalidateEntry[]; readYourOwnWrites?: boolean } = {}) {
    return createConsistencyPreset("manual", options);
  },
  tags(entries: InvalidateEntry[]) {
    return createConsistencyPreset("stale-while-revalidate", {
      tags: entries,
      readYourOwnWrites: false,
    });
  },
  paths(entries: InvalidateEntry[]) {
    return createConsistencyPreset("immediate", {
      paths: entries,
      readYourOwnWrites: true,
    });
  },
};

export function defineTags<T extends InvalidationRegistryShape>(
  factory: (builder: typeof tags) => T,
): T {
  return factory(tags);
}

export function definePaths<T extends InvalidationRegistryShape>(
  factory: (builder: typeof paths) => T,
): T {
  return factory(paths);
}

/**
 * The cache tags of a read, from the same registry the mutations invalidate,
 * so the strings on both sides cannot drift apart:
 *
 * ```ts
 * async function listTodos() {
 *   "use cache";
 *   cacheTag(...cacheTags(todoInvalidation.tags.todos.list()));
 *   return db.todo.findMany();
 * }
 * // or: unstable_cache(listTodos, ["todos"], { tags: cacheTags(todoInvalidation.tags.todos.list()) })
 * ```
 *
 * Paths are not cache tags: passing one throws, because the read would never
 * be refreshed by it. Use `revalidatePath` targets in `consistency` instead.
 */
export function cacheTags(...entries: InvalidateEntry[]): string[] {
  return entries.map((entry) => {
    if (entry.kind !== "tag") {
      throw new Error(`cacheTags: "${entry.value}" is a path, not a cache tag.`);
    }

    return entry.value;
  });
}

export function createInvalidationRegistry<T extends InvalidationRegistryShape>(
  registry: T,
): T {
  return registry;
}

export type { ServerActionAdapterOptions, ServerActionContext } from "./adapters.js";
