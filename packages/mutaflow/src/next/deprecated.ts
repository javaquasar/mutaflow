// next-safe-action has one home, mutaflow/next-safe-action. mutaflow/next
// keeps these names, deprecated, for one minor release.
import * as adapters from "./adapters.js";

/** @deprecated since 0.8: use createNextSafeActionAdapter from mutaflow/next-safe-action. Removed from mutaflow/next in 1.0. */
export const createNextSafeActionAdapter: typeof adapters.createNextSafeActionAdapter = adapters.createNextSafeActionAdapter;

/** @deprecated since 0.8: use isNextSafeActionError from mutaflow/next-safe-action. Removed from mutaflow/next in 1.0. */
export const isNextSafeActionError: typeof adapters.isNextSafeActionError = adapters.isNextSafeActionError;

/** @deprecated since 0.8: use NextSafeActionError from mutaflow/next-safe-action. Removed from mutaflow/next in 1.0. */
export const NextSafeActionError: typeof adapters.NextSafeActionError = adapters.NextSafeActionError;
/** @deprecated since 0.8: use NextSafeActionError from mutaflow/next-safe-action. Removed from mutaflow/next in 1.0. */
export type NextSafeActionError = adapters.NextSafeActionError;
