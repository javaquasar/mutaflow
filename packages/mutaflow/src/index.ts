export { resolveFlowAction, isFlowActionAdapter } from "./core/action.js";
export {
  actionFailure,
  conflictFailure,
  FlowActionError,
  getConflict,
  isActionFailure,
  isFlowActionError,
  unwrapActionResult,
  withActionFailures,
} from "./core/actionFailure.js";
export type { ActionFailure, ActionFailureInit, ActionResult, MutationConflict, MutationVersion } from "./core/actionFailure.js";
export { isMutationSkippedError, MutationSkippedError } from "./core/concurrency.js";
export {
  getMutationState,
  type MutationRunStatus,
  type MutationRunSummary,
  type MutationState,
  type MutationStateFilter,
} from "./core/mutationState.js";
export type { MutationSkipReason } from "./core/concurrency.js";
export { defineFlowContract, resolveFlowContract } from "./core/contract.js";
export { PROTOCOL_VERSION } from "./core/protocol.js";
export { createFlow } from "./core/createFlow.js";
export { defineResource } from "./core/resource.js";
export { createMutationEventStore } from "./core/events.js";
export { reviveMutationError, serializeMutationEvent } from "./core/serialize.js";
export { createRecording, parseRecording } from "./core/recording.js";
export {
  createFaultInjector,
  getInstalledFaultInjector,
  installFaultInjector,
  InjectedFaultError,
  type Fault,
  type FaultInjector,
  type FaultInjectorOptions,
} from "./core/faults.js";
export type { CreateRecordingOptions, MutationRecording } from "./core/recording.js";
export { FlowFormValidationError, formDataToObject, formParser, isFlowFormValidationError, issuesToFormErrors } from "./core/form.js";
export type { FormFieldErrors, StandardSchemaIssue, StandardSchemaLike, StandardSchemaResult } from "./core/form.js";
export type { SerializedError, SerializedMutationEvent, SerializeMutationEventOptions } from "./core/serialize.js";
export { getFlowName, runFlow } from "./core/runFlow.js";
export { deepEqual, mergeChanges, mergeStrategies, mergeText, unresolved } from "./core/merge.js";
export type { FieldConflict, MergeOptions, MergeResult, MergeStrategy } from "./core/merge.js";
export {
  createIdRegistry,
  createTempId,
  defaultIdRegistry,
  DependencyError,
  isDependencyError,
  resolveTempId,
} from "./core/tempIds.js";
export type { DependencyErrorReason, IdRegistry, TempIdStatus } from "./core/tempIds.js";
export { createResourceStore } from "./core/store.js";
export { optimistic } from "./optimistic.js";
export type { OptimisticPatch } from "./optimistic.js";
export type {
  ConsistencyPreset,
  ConsistencyStrategy,
  ErrorContext,
  FlowAction,
  FlowActionAdapter,
  FlowActionContext,
  FlowBaseContext,
  FlowConcurrency,
  FlowConcurrencyMode,
  FlowUndo,
  FlowConfig,
  FlowContract,
  FlowDefinition,
  FormFlowDefinition,
  FlowErrorHookContext,
  FlowFieldErrors,
  FlowJournalEntry,
  FlowTempId,
  FlowCoalesce,
  FlowRunJournal,
  FlowFormState,
  FlowFormStatus,
  FlowMeta,
  FlowMiddleware,
  FlowMiddlewareContext,
  FlowMiddlewareNext,
  FlowRunOptions,
  FlowRunResult,
  FlowRunStatus,
  FlowSettledHookContext,
  FlowStage,
  FlowSuccessHookContext,
  FormFieldName,
  InvalidateEntry,
  LockManagerLike,
  MutationEvent,
  MutationEventListener,
  MutationEventSink,
  MutationEventStore,
  MutationEventStoreOptions,
  MutationEventType,
  OptimisticConfig,
  ReconcileConfig,
  ResolvedFlowContract,
  ResourceKey,
  ResourceListener,
  ResourceStore,
  SuccessContext,
  UseFlowFormOptions,
  UseFlowFormResult,
  UseFormFlowOptions,
  UseFlowOptions,
  UseFlowResult,
  UseFlowRunOptions,
  UseOptimisticFlowOptions,
  UseOptimisticFlowResult,
} from "./types.js";

// next-safe-action has one home, mutaflow/next-safe-action; these names stay
// here, deprecated, for one minor release.
import type * as NextSafeActionTypes from "./types.js";

/** @deprecated since 0.8: use NextSafeActionLike from mutaflow/next-safe-action. Removed from mutaflow in 1.0. */
export type NextSafeActionLike<TInput, TResult> = NextSafeActionTypes.NextSafeActionLike<TInput, TResult>;
/** @deprecated since 0.8: use NextSafeActionResult from mutaflow/next-safe-action. Removed from mutaflow in 1.0. */
export type NextSafeActionResult<TResult> = NextSafeActionTypes.NextSafeActionResult<TResult>;
/** @deprecated since 0.8: use NextSafeActionErrorKind from mutaflow/next-safe-action. Removed from mutaflow in 1.0. */
export type NextSafeActionErrorKind = NextSafeActionTypes.NextSafeActionErrorKind;
/** @deprecated since 0.8: use NextSafeActionAdapterOptions from mutaflow/next-safe-action. Removed from mutaflow in 1.0. */
export type NextSafeActionAdapterOptions = NextSafeActionTypes.NextSafeActionAdapterOptions;
