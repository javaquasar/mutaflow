export {
  cacheTags,
  createInvalidationRegistry,
  consistency,
  definePaths,
  defineTags,
  paths,
  tags,
} from "./next/index.js";
export { createServerActionAdapter } from "./next/adapters.js";
export { createNextSafeActionAdapter, isNextSafeActionError, NextSafeActionError } from "./next/deprecated.js";
export type { ServerActionAdapterOptions, ServerActionContext } from "./next/adapters.js";
export { defineMutation } from "./next/mutation.js";
export { BatchCallError, createActionBatcher } from "./next/batch.js";
export type { ActionBatcher, ActionBatcherOptions, BatchAction, BatchItem, BatchItemResult } from "./next/batch.js";
export type { Mutation, MutationClientOptions, MutationDefinition, MutationMergeResult, MutationVersionField } from "./next/mutation.js";
