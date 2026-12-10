/**
 * Three-way merge of an edit with a change someone else saved: `base` is the
 * record the user started from, `mine` the user's edit, `theirs` the record
 * as it is now on the server. Fields only one side changed merge on their
 * own; fields both sides changed differently are conflicts.
 */

/** A field both sides changed, to differently. */
export type FieldConflict = {
  /** The path of the field, e.g. `"title"` or `"address.city"`. */
  path: string;
  base: unknown;
  mine: unknown;
  theirs: unknown;
};

/** Merges one field both sides changed; returns `unresolved` to leave it a conflict. */
export type MergeStrategy = (values: { base: unknown; mine: unknown; theirs: unknown; path: string }) => unknown;

export type MergeOptions = {
  /** Strategies by field path, e.g. `{ tags: mergeStrategies.union(), notes: mergeStrategies.text() }`. */
  strategies?: Record<string, MergeStrategy>;
  /** Fields to leave out of the merge (they keep `mine`), e.g. `["version"]`. */
  ignore?: string[];
};

export type MergeResult<T> = {
  /** The merged value. A conflicting field holds `theirs` until it is resolved. */
  merged: T;
  conflicts: FieldConflict[];
  /** No conflicts: the merged value can be saved as it is. */
  clean: boolean;
};

/** Returned by a strategy that cannot merge the values. */
export const unresolved: unique symbol = Symbol("mutaflow.merge.unresolved");

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Structural equality for JSON-like data; dates by time.
 * Internal: not exported from an entry point.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }

  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }

  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
  }

  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((key) => deepEqual(a[key], b[key]));
  }

  return false;
}

function mergeValue(
  base: unknown,
  mine: unknown,
  theirs: unknown,
  path: string,
  options: MergeOptions,
  conflicts: FieldConflict[],
): unknown {
  if (deepEqual(mine, base)) {
    return theirs;
  }

  if (deepEqual(theirs, base) || deepEqual(mine, theirs)) {
    return mine;
  }

  const strategy = options.strategies?.[path];

  if (strategy) {
    const value = strategy({ base, mine, theirs, path });

    if (value !== unresolved) {
      return value;
    }
  } else if (isPlainObject(mine) && isPlainObject(theirs) && (base === undefined || isPlainObject(base))) {
    // Both changed an object: merge its fields one by one.
    return mergeObject((base ?? {}) as Record<string, unknown>, mine, theirs, path, options, conflicts);
  }

  conflicts.push({ path, base, mine, theirs });
  return theirs;
}

function mergeObject(
  base: Record<string, unknown>,
  mine: Record<string, unknown>,
  theirs: Record<string, unknown>,
  prefix: string,
  options: MergeOptions,
  conflicts: FieldConflict[],
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(base), ...Object.keys(theirs), ...Object.keys(mine)]);

  for (const key of keys) {
    const path = prefix ? `${prefix}.${key}` : key;

    if (options.ignore?.includes(path)) {
      if (key in mine) {
        merged[key] = mine[key];
      }
      continue;
    }

    const value = mergeValue(base[key], mine[key], theirs[key], path, options, conflicts);

    // A field one side removed stays removed.
    if (value !== undefined || (key in mine && key in theirs)) {
      merged[key] = value;
    }
  }

  return merged;
}

/**
 * Merges an edit (`mine`) with the record as it is now (`theirs`), both made
 * from `base`:
 *
 * ```ts
 * const { merged, conflicts } = mergeChanges({
 *   base: { title: "Milk", notes: "2l", done: false },     // what the user loaded
 *   mine: { title: "Oat milk", notes: "2l", done: false }, // the user's edit
 *   theirs: { title: "Milk", notes: "2l", done: true },    // saved meanwhile
 * });
 * // merged: { title: "Oat milk", notes: "2l", done: true }, conflicts: []
 * ```
 *
 * Plain objects merge field by field, at any depth; other values (strings,
 * arrays, dates) as a whole, unless a strategy is given for their path.
 */
export function mergeChanges<T extends Record<string, unknown>>(
  values: { base: Partial<T> | undefined; mine: T; theirs: Partial<T> | undefined },
  options: MergeOptions = {},
): MergeResult<T> {
  const conflicts: FieldConflict[] = [];
  const merged = mergeObject(
    (values.base ?? {}) as Record<string, unknown>,
    values.mine,
    (values.theirs ?? {}) as Record<string, unknown>,
    "",
    options,
    conflicts,
  ) as T;

  return { merged, conflicts, clean: conflicts.length === 0 };
}

type Hunk = { start: number; end: number; lines: string[] };

/** The changes from `base` to `side`, as replaced ranges of base lines (LCS). */
function hunksOf(base: string[], side: string[]): Hunk[] {
  const n = base.length;
  const m = side.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));

  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i]![j] = base[i] === side[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }

  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  let open: Hunk | undefined;

  const close = () => {
    if (open) {
      hunks.push(open);
      open = undefined;
    }
  };

  while (i < n || j < m) {
    if (i < n && j < m && base[i] === side[j]) {
      close();
      i += 1;
      j += 1;
    } else if (j < m && (i === n || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) {
      open ??= { start: i, end: i, lines: [] };
      open.lines.push(side[j]!);
      j += 1;
    } else {
      open ??= { start: i, end: i, lines: [] };
      open.end = i + 1;
      i += 1;
    }
  }

  close();
  return hunks;
}

function overlaps(a: Hunk, b: Hunk) {
  // Two insertions at the same place, or ranges that share a line.
  return a.start === b.start || (a.start < b.end && b.start < a.end);
}

/** Line-based three-way merge of text; undefined when both sides changed the same lines differently. */
export function mergeText(base: string, mine: string, theirs: string): string | undefined {
  const baseLines = base.split("\n");
  const mineHunks = hunksOf(baseLines, mine.split("\n"));
  const theirHunks = hunksOf(baseLines, theirs.split("\n"));
  const all = [...mineHunks.map((hunk) => ({ hunk, side: "mine" })), ...theirHunks.map((hunk) => ({ hunk, side: "theirs" }))].sort(
    (a, b) => a.hunk.start - b.hunk.start || a.hunk.end - b.hunk.end,
  );
  const applied: Hunk[] = [];

  for (const { hunk } of all) {
    const previous = applied.at(-1);

    if (previous && overlaps(previous, hunk)) {
      // The same change on both sides merges; different ones do not.
      if (previous.start === hunk.start && previous.end === hunk.end && previous.lines.join("\n") === hunk.lines.join("\n")) {
        continue;
      }
      return undefined;
    }

    applied.push(hunk);
  }

  const output: string[] = [];
  let line = 0;

  for (const hunk of applied) {
    output.push(...baseLines.slice(line, hunk.start), ...hunk.lines);
    line = hunk.end;
  }

  output.push(...baseLines.slice(line));
  return output.join("\n");
}

/** Strategies for fields both sides changed. */
export const mergeStrategies = {
  /** Keep the user's value. */
  mine:
    (): MergeStrategy =>
    ({ mine }) =>
      mine,
  /** Keep the saved value. */
  theirs:
    (): MergeStrategy =>
    ({ theirs }) =>
      theirs,
  /** The larger number, e.g. for a counter both sides raised. */
  max:
    (): MergeStrategy =>
    ({ mine, theirs }) =>
      Math.max(Number(mine), Number(theirs)),
  /**
   * Arrays of primitives as sets: items either side added are kept, items
   * either side removed are removed. Order: theirs, then mine's additions.
   */
  union:
    (): MergeStrategy =>
    ({ base, mine, theirs }) => {
      const baseItems = Array.isArray(base) ? base : [];
      const mineItems = Array.isArray(mine) ? mine : [];
      const theirItems = Array.isArray(theirs) ? theirs : [];
      const removedByMe = baseItems.filter((item) => !mineItems.some((other) => deepEqual(other, item)));
      const addedByMe = mineItems.filter((item) => !baseItems.some((other) => deepEqual(other, item)));
      const kept = theirItems.filter((item) => !removedByMe.some((other) => deepEqual(other, item)));
      return [...kept, ...addedByMe.filter((item) => !kept.some((other) => deepEqual(other, item)))];
    },
  /** Text merged line by line; a conflict when both changed the same lines. */
  text:
    (): MergeStrategy =>
    ({ base, mine, theirs }) =>
      typeof base === "string" && typeof mine === "string" && typeof theirs === "string"
        ? (mergeText(base, mine, theirs) ?? unresolved)
        : unresolved,
};
