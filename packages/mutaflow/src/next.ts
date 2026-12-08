export {
  cacheTags,
  createInvalidationRegistry,
  consistency,
  definePaths,
  defineTags,
  paths,
  tags,
} from "./next/index.js";
export {
  createNextSafeActionAdapter,
  createServerActionAdapter,
  isNextSafeActionError,
  NextSafeActionError,
} from "./next/adapters.js";
export type { ServerActionAdapterOptions, ServerActionContext } from "./next/adapters.js";
export { defineMutation } from "./next/mutation.js";
export type { Mutation, MutationClientOptions, MutationDefinition, MutationMergeResult, MutationVersionField } from "./next/mutation.js";
