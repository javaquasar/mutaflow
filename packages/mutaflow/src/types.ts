import type { IdRegistry } from "./core/tempIds.js";
import type { FaultInjector } from "./core/faults.js";
import type { ActionFailure } from "./core/actionFailure.js";

export type FlowStage = "idle" | "optimistic" | "running" | "success" | "error" | "rolled_back" | "cancelled";

export type FlowMeta = Record<string, unknown>;

export type InvalidateEntry = { kind: "tag"; value: string } | { kind: "path"; value: string };

export type ConsistencyStrategy = "immediate" | "stale-while-revalidate" | "manual";

export type ConsistencyPreset = {
  strategy: ConsistencyStrategy;
  readYourOwnWrites: boolean;
  invalidations: InvalidateEntry[];
};

export type SuccessContext<TInput, TResult> = {
  input: TInput;
  result: TResult;
};

export type ErrorContext<TInput> = {
  input: TInput;
  error: unknown;
};

export type ResourceListener = () => void;

declare const resourceValueType: unique symbol;

/**
 * A resource key that carries the type of its value. At runtime it is the plain
 * string, so it works anywhere a key is expected (store, events, devtools).
 * Create one with `defineResource<Todo[]>("todos:list")`.
 *
 * Plain strings are still accepted wherever a `ResourceKey` is expected;
 * they simply carry no value type.
 */
export type ResourceKey<TValue> = string & { readonly [resourceValueType]?: TValue };

export type ResourceStore = {
  register<TValue>(target: ResourceKey<TValue>, initialValue: TValue): void;
  has(target: string): boolean;
  get<TValue>(target: ResourceKey<TValue>): TValue | undefined;
  set<TValue>(target: ResourceKey<TValue>, value: TValue): TValue;
  /**
   * Changes the confirmed value. In `createResourceStore`, `updater` gets the
   * confirmed value, without the optimistic layers, and the layers are
   * applied again on top.
   */
  update<TValue>(target: ResourceKey<TValue>, updater: (current: TValue | undefined) => TValue): TValue;
  subscribe(target: string, listener: ResourceListener): () => void;
  snapshot(): Record<string, unknown>;
  /** The confirmed value, without the optimistic layers of runs in flight. */
  getConfirmed?<TValue>(target: ResourceKey<TValue>): TValue | undefined;
  /** How many runs have an optimistic layer on the resource. */
  pendingLayers?(target: string): number;
  /**
   * Adds the optimistic update of a run as a layer over the confirmed value.
   * A run that already has a layer gets it replaced in place. Throws if
   * `apply` throws, and then changes nothing. For a target that stands for
   * several resources (`queriesTarget` of `mutaflow/query`), `apply` also gets
   * the resource it is called for.
   */
  addLayer?<TValue>(target: ResourceKey<TValue>, id: string, apply: (current: TValue | undefined, target?: string) => TValue): void;
  /** Takes a run's layer away (rollback). Other layers stay. */
  removeLayer?(target: string, id: string): boolean;
  /** Folds a run's layer into the confirmed value (success), then applies `then` to it (reconcile). */
  commitLayer?<TValue>(target: ResourceKey<TValue>, id: string, then?: (confirmed: TValue | undefined) => TValue): boolean;
};

/**
 * A store that keeps optimistic updates as layers, as `createResourceStore` and
 * `createQueryCacheStore` do: the layer methods, optional in `ResourceStore`, are there.
 */
export type LayeredResourceStore = ResourceStore &
  Required<Pick<ResourceStore, "getConfirmed" | "pendingLayers" | "addLayer" | "removeLayer" | "commitLayer">>;

export type MutationEventType =
  | "flow:start"
  | "flow:optimistic-applied"
  | "flow:undo-window"
  | "flow:retrying"
  | "flow:queued"
  | "flow:success"
  | "flow:error"
  | "flow:cancelled"
  | "flow:rolled-back"
  | "flow:reconciled";

export type MutationEvent = {
  type: MutationEventType;
  timestamp: number;
  flowName: string;
  flowId: string;
  attempt: number;
  stage: FlowStage;
  meta?: FlowMeta;
  target?: string;
  input?: unknown;
  result?: unknown;
  error?: unknown;
  invalidations?: InvalidateEntry[];
  consistency?: ConsistencyPreset;
  redirectTo?: string;
  /** Milliseconds since the run started. Set on `flow:success`, `flow:error` and `flow:cancelled`. */
  durationMs?: number;
  /** On `flow:undo-window`: when the window ends and the action is called (epoch milliseconds). */
  undoUntil?: number;
  /** The mutation id of the run: the key of its outbox entry and of `idempotency` on the server. */
  mutationId?: string;
  /**
   * Set on events that another browser tab emitted and `createTabSync` passed
   * on: the id of that tab. Unset for this tab's own runs.
   */
  origin?: string;
};

export type MutationEventListener = () => void;

/**
 * Receives every event as it is emitted, e.g. to forward it to OpenTelemetry,
 * Sentry or a log. A sink that throws does not affect the flow.
 */
export type MutationEventSink = ((event: MutationEvent) => void) & {
  /**
   * Optional. The W3C `traceparent` of the span a tracing sink keeps for a run
   * in flight. The flow sends it with the action call, so the server can
   * continue the trace. `createOpenTelemetrySink` provides it.
   */
  traceparent?: (flowId: string) => string | undefined;
};

export type MutationEventStoreOptions = {
  /**
   * How many events the store keeps for devtools and `getEvents()`. Older events
   * are dropped. Sinks still receive every event. Defaults to 1000; `0` keeps none.
   */
  limit?: number;
  sinks?: MutationEventSink[];
  /** Called when a sink throws. Defaults to `console.error`. */
  onSinkError?: (error: unknown, event: MutationEvent) => void;
};

export type MutationEventStore = {
  emit: (event: MutationEvent) => void;
  getEvents: () => MutationEvent[];
  clear: () => void;
  subscribe: (listener: MutationEventListener) => () => void;
  /** The `traceparent` of a run in flight, from the first sink that provides one. */
  traceparent?: (flowId: string) => string | undefined;
  /**
   * Adds an event that happened elsewhere, such as in another tab
   * (`createTabSync`), to the log without passing it to the sinks: the tab
   * that ran the flow already reported it.
   */
  ingest?: (event: MutationEvent) => void;
};

export type FlowActionContext = {
  flowId: string;
  /**
   * A random id for this run, the same for every attempt (see `retries`).
   * A server can use it as an idempotency key, so that a retry after a lost
   * response does not repeat the mutation.
   */
  mutationId: string;
  /**
   * The W3C trace context of the run's client span, when the event store has a
   * tracing sink (`createOpenTelemetrySink`). The server action continues it.
   */
  traceparent?: string;
  attempt: number;
  signal: AbortSignal;
};

export type FlowAction<TInput, TResult> = (input: TInput, context: FlowActionContext) => Promise<TResult>;

export type FlowActionAdapter<TInput, TResult> = {
  kind: string;
  name?: string;
  run: FlowAction<TInput, TResult>;
};

export type NextSafeActionResult<TResult> = {
  data?: TResult;
  validationErrors?: unknown;
  serverError?: unknown;
};

export type NextSafeActionErrorKind = "server" | "validation" | "missing-data";

export type NextSafeActionLike<TInput, TResult> = (input: TInput) => Promise<NextSafeActionResult<TResult>>;

export type NextSafeActionAdapterOptions = {
  name?: string;
};

/**
 * `TState` is the type of the optimistic resource. It is inferred from a typed
 * `target` (`defineResource<Todo[]>(...)`) or from the state passed to
 * `useOptimisticFlow`. Without either, it stays `any` (the untyped behavior).
 *
 * Callbacks use method syntax on purpose: it keeps a flow over `Todo[]` usable
 * wherever a flow over an unspecified state is accepted (`runFlow`, `useFlow`).
 */
export type OptimisticConfig<TInput, TResult, TState = any> = {
  target?: ResourceKey<TState>;
  /**
   * The state with the change of `input`. With a store, `target` is the
   * resource it is called for: one of several, when `target` of the config
   * is `queriesTarget(...)` of `mutaflow/query`.
   */
  apply?(current: TState, input: TInput, target?: string): TState;
  rollback?(current: TState, input: TInput, error: unknown): TState;
  onSuccess?(current: TState, result: TResult, input: TInput): TState;
  /**
   * The other resources of the store that show this change, e.g. the page of
   * the item next to its list. They are confirmed and rolled back together
   * with `target`. A resource that is not loaded is left alone.
   *
   * ```ts
   * also: (input) => [optimistic.patch(queryTarget<Todo>(["todos", input.id]), (todo) => ({ ...todo, done: input.done }))]
   * ```
   *
   * It needs a store with layers: `useOptimisticFlow` shows only its `state`.
   */
  also?(input: TInput): readonly OptimisticUpdate<TInput>[];
};

/** One update of `optimistic.also`: `optimistic.patch(...)`, a helper such as `optimistic.remove(...)`, or an object. */
export type OptimisticUpdate<TInput = any> = {
  target?: ResourceKey<any>;
  apply?(current: any, input: TInput, target?: string): unknown;
  /** Applied to the confirmed value after a success, e.g. to replace a temporary item. */
  onSuccess?(current: any, result: any, input: TInput): unknown;
};

export type ReconcileConfig<TResult, TState = any> = {
  target?: ResourceKey<TState>;
  onSuccess?(current: TState, result: TResult): TState;
};

export type FlowBaseContext<TInput, TResult, TMeta extends FlowMeta = FlowMeta> = {
  flow: FlowDefinition<TInput, TResult, TMeta>;
  input: TInput;
  flowId: string;
  attempt: number;
  signal: AbortSignal;
  meta: TMeta;
};

export type FlowMiddlewareNext<TResult> = () => Promise<TResult>;

export type FlowMiddlewareContext<TInput, TResult, TMeta extends FlowMeta = FlowMeta> = FlowBaseContext<TInput, TResult, TMeta>;

export type FlowMiddleware<TInput, TResult, TMeta extends FlowMeta = FlowMeta> = (
  context: FlowMiddlewareContext<TInput, TResult, TMeta>,
  next: FlowMiddlewareNext<TResult>,
) => Promise<TResult>;

export type FlowSuccessHookContext<TInput, TResult, TMeta extends FlowMeta = FlowMeta> = FlowBaseContext<TInput, TResult, TMeta> & {
  result: TResult;
  invalidations: InvalidateEntry[];
  consistency?: ConsistencyPreset;
  redirectTo?: string;
};

export type FlowErrorHookContext<TInput, TResult, TMeta extends FlowMeta = FlowMeta> = FlowBaseContext<TInput, TResult, TMeta> & {
  error: unknown;
  cancelled: boolean;
};

export type FlowSettledHookContext<TInput, TResult, TMeta extends FlowMeta = FlowMeta> = FlowBaseContext<TInput, TResult, TMeta> & {
  result?: TResult;
  error?: unknown;
  cancelled: boolean;
  invalidations?: InvalidateEntry[];
  consistency?: ConsistencyPreset;
  redirectTo?: string;
};

/**
 * How runs of the same flow (and the same key) share the server:
 * - `"parallel"`: every run calls its action at once (the default).
 * - `"queue"`: one action call at a time, in the order the runs started.
 * - `"drop"`: a run is skipped while another one is in flight.
 * - `"latest"`: one call at a time; of the runs waiting, only the newest is kept.
 *
 * No mode aborts an action call that already started: a Server Action cannot
 * be stopped once it was sent. Skipped runs end as `cancelled` with a
 * `MutationSkippedError`, and their optimistic state is rolled back.
 */
export type FlowConcurrencyMode = "parallel" | "queue" | "drop" | "latest";

/**
 * The part of the Web Locks API (`navigator.locks`) that cross-tab
 * concurrency and the outbox use. Pass your own for tests or other runtimes.
 */
export type LockManagerLike = {
  request(
    name: string,
    options: { mode?: "exclusive" | "shared"; ifAvailable?: boolean; signal?: AbortSignal },
    callback: (lock: unknown) => unknown,
  ): Promise<unknown>;
};

export type FlowConcurrency<TInput> =
  | FlowConcurrencyMode
  | {
      mode: FlowConcurrencyMode;
      /** Runs with different keys do not wait for each other, e.g. `(input) => input.id`. */
      key?: (input: TInput) => string | number;
      /**
       * Applies the mode across the browser tabs of the site, not only within
       * this page: with `"drop"`, a payment in flight in one tab skips a click in
       * another; with `"queue"` and `"latest"`, tabs take turns. Uses the Web
       * Locks API (`navigator.locks`); where it is missing, the mode applies
       * within the page only. Pass `{ locks }` to use another lock manager.
       */
      tabs?: boolean | { locks?: LockManagerLike };
    };

/** See `FlowConfig.undo`. */
export type FlowUndo = {
  /** How long the action waits, in milliseconds. */
  delayMs: number;
};

export type FlowConfig<TInput, TResult, TMeta extends FlowMeta = FlowMeta, TState = any, TReconcileState = TState> = {
  /**
   * Stable name reported as `flowName` in events, devtools, OpenTelemetry spans
   * and Sentry tags. Defaults to the adapter name or the action function name,
   * which minifiers can rename in production builds, so set it explicitly.
   */
  name?: string;
  /** How concurrent runs of this flow are scheduled; see `FlowConcurrencyMode`. Defaults to `"parallel"`. */
  concurrency?: FlowConcurrency<TInput>;
  /**
   * Holds the action for `delayMs` after the optimistic update is shown, so the
   * user can take the change back ("Deleted. Undo"): cancelling the run within
   * the window (`cancel(flowId)` or the run's `signal`) rolls back the
   * optimistic update, and the action is never called. The run emits
   * `flow:undo-window` with `undoUntil` when the window opens.
   *
   * The held change lives in the page: if the page is closed within the
   * window, the action is not called.
   */
  undo?: FlowUndo;
  /**
   * Waits out a rate limit. When the server answers with code `"rate_limited"`
   * and `retryAfterMs` (as `createMutationAction` with `rateLimit` does), the
   * run keeps its optimistic update, waits that long, and calls the action
   * again with the same mutation id. `true` waits at most 10 s at a time and
   * twice per run; `maxWaitMs` and `maxWaits` change that. A longer wait ends
   * the run with the failure, as without this option; cancelling during the
   * wait cancels the run.
   */
  waitOnRateLimit?: boolean | { maxWaitMs?: number; maxWaits?: number };
  /**
   * For a flow that creates an item with a temporary id (`createTempId()`):
   * where the temporary id is in the input, and the real id in the result.
   * Runs of other flows whose input holds the temporary id wait for the real
   * id and are sent with it; if this run fails, they fail with `DependencyError`.
   */
  tempId?: FlowTempId<TInput, TResult>;
  /**
   * Merges runs started in quick succession into one call: autosave while
   * typing, or several edits of one record. A run that starts while an
   * earlier run with the same key waits for its quiet period has its input
   * merged into that run and ends with its outcome; only the merged input is sent.
   */
  coalesce?: FlowCoalesce<TInput>;
  /**
   * The action may return `actionFailure(...)` for expected failures. `TResult`
   * is the success type: failures are excluded from it and reported as `FlowActionError`.
   */
  action: FlowAction<TInput, TResult | ActionFailure<any>> | FlowActionAdapter<TInput, TResult | ActionFailure<any>>;
  meta?: TMeta;
  middleware?: FlowMiddleware<TInput, TResult, TMeta>[];
  optimistic?: OptimisticConfig<TInput, TResult, TState>;
  reconcile?: ReconcileConfig<TResult, TReconcileState>;
  invalidate?: InvalidateEntry[] | ((ctx: SuccessContext<TInput, TResult>) => InvalidateEntry[]);
  consistency?: ConsistencyPreset | ((ctx: SuccessContext<TInput, TResult>) => ConsistencyPreset);
  redirect?: string | ((ctx: SuccessContext<TInput, TResult>) => string | void);
  beforeRun?: (ctx: FlowBaseContext<TInput, TResult, TMeta>) => void | Promise<void>;
  /**
   * After the action succeeded and the optimistic update was reconciled: the
   * input and result, and the run (`flowId`, `attempt`, `meta`,
   * `invalidations`, `consistency`, `redirectTo`). An error thrown here fails the run.
   */
  onSuccess?: (ctx: FlowSuccessHookContext<TInput, TResult, TMeta>) => void | Promise<void>;
  /** After the run failed or was cancelled (`cancelled`), with the error, the input and the run. */
  onError?: (ctx: FlowErrorHookContext<TInput, TResult, TMeta>) => void | Promise<void>;
  onSettled?: (ctx: FlowSettledHookContext<TInput, TResult, TMeta>) => void | Promise<void>;
};

/**
 * The cache effects of a mutation, shared between the server action that
 * applies them and the client flow that reports them.
 */
export type FlowContract<TInput, TResult> = {
  invalidate?: FlowConfig<TInput, TResult>["invalidate"];
  consistency?: FlowConfig<TInput, TResult>["consistency"];
  /**
   * What to invalidate when the handler of the server action fails, for a
   * mutation whose failure changes data too: a saga that undid its steps, a
   * write that got half done. Applied on the server only, with `updateTag`
   * when it is bound (read-your-own-writes), else `revalidateTag`. Not applied
   * when the call was refused before the handler ran (`ctx`, `authorize`,
   * `rateLimit`, `precondition`, input validation) or when the handler threw
   * an error other than `FlowActionError`.
   */
  invalidateOnFailure?: InvalidateEntry[] | ((ctx: FailureContext<TInput>) => InvalidateEntry[]);
};

/** What `invalidateOnFailure` gets: the input and the failure the handler returned. */
export type FailureContext<TInput> = {
  input: TInput;
  failure: ActionFailure<TInput>;
};

export type ResolvedFlowContract = {
  invalidations: InvalidateEntry[];
  consistency?: ConsistencyPreset;
};

// The variance is declared, not measured: TypeScript can cache a wrong variance
// for this type while it infers generics from a `FormFlowDefinition`, and then
// stop reporting mismatched result or state types anywhere in the program.
export type FlowDefinition<in out TInput, in out TResult, in out TMeta extends FlowMeta = FlowMeta, in out TState = any> = {
  kind: "mutaflow.flow";
  config: FlowConfig<TInput, TResult, TMeta, TState, any>;
};

/**
 * A flow that also reads its input from a form, such as the flow from
 * `defineMutation(...).client(...)`. `useFlowForm` uses its `parse` when the
 * options do not pass one.
 */
export type FormFlowDefinition<TInput, TResult, TMeta extends FlowMeta = FlowMeta, TState = any> = FlowDefinition<
  TInput,
  TResult,
  TMeta,
  TState
> & {
  parse(formData: FormData): TInput | Promise<TInput>;
};

/**
 * Keeps runs that have not reached the server yet, so they survive a reload
 * or a lost connection. `createMutationOutbox` from `mutaflow/outbox` is one;
 * `runFlow` calls it at each step of a run.
 */
export type FlowRunJournal = {
  /** A run is about to call its action (after its undo window, if any, is scheduled). */
  begin(entry: FlowJournalEntry): void | Promise<void>;
  /** The run is settled: the server answered, or the run was cancelled. Forget it. */
  finish(mutationId: string): void | Promise<void>;
  /**
   * The action failed without an answer from the server (e.g. offline). Keep it
   * for later. `layers` is where its optimistic update stays, with `keepsOptimistic`.
   */
  defer(mutationId: string, error: unknown, layers?: readonly { target: string; id: string }[]): void | Promise<void>;
  /**
   * Whether a run this journal keeps for later also keeps its optimistic
   * update in `store` until it is sent, instead of rolling it back. The
   * journal then removes the update if the run is never sent.
   */
  keepsOptimistic?(store: ResourceStore): boolean;
  /**
   * Whether this journal can run the flow with this name again. A journal that
   * `MutaflowProvider` gives to all flows is left out for the others.
   */
  accepts?(flowName: string): boolean;
};

/** What a journal keeps of a run. `input` must survive structured cloning (or JSON, for some storages). */
export type FlowCoalesce<TInput> = {
  /** Merges a later input into the input waiting to be sent. */
  merge: (earlier: TInput, later: TInput) => TInput;
  /** Runs with different keys are not merged. Default: the concurrency key, else one key. */
  key?: (input: TInput) => string | number;
  /** Sends when no run joined for this long. Default: 0 (runs started in the same tick). */
  delayMs?: number;
  /** Sends at the latest this long after the first run, while runs keep joining. */
  maxWaitMs?: number;
};

export type FlowTempId<TInput, TResult> = {
  /** The temporary id the run creates, e.g. `(input) => input.id`. */
  from: (input: TInput) => string | undefined;
  /** The real id the server gave it, e.g. `(result) => result.id`. */
  to: (result: TResult, input: TInput) => string;
};

export type FlowJournalEntry = {
  mutationId: string;
  flowName: string;
  flowId: string;
  input: unknown;
  /** The temporary id the run creates (see `tempId`), so the outbox sends it before the runs that use it. */
  tempId?: string;
  /** When the action may be called (the end of the undo window), in epoch milliseconds. */
  notBefore: number;
  createdAt: number;
};

export type FlowRunOptions<TMeta extends FlowMeta = FlowMeta> = {
  store?: ResourceStore;
  events?: MutationEventStore;
  flowId?: string;
  /** The idempotency key sent with every attempt. Defaults to a random id per run. */
  mutationId?: string;
  retries?: number;
  signal?: AbortSignal;
  meta?: Partial<TMeta> & FlowMeta;
  /**
   * Records the run until the server answers (see `createMutationOutbox`).
   * A run that fails without an answer, e.g. offline, ends with `queued: true`
   * and is sent again later with the same mutation id.
   */
  outbox?: FlowRunJournal;
  /** The registry of temporary ids. Default: the shared one `createTempId` uses. */
  ids?: IdRegistry;
  /** Injects faults into the action for development (`createFaultInjector`). Default: the one `installFaultInjector` installed. */
  faults?: FaultInjector;
};

/**
 * Run options that only mutaflow's own modules pass (`useOptimisticFlow`, the
 * outbox, `@mutaflow/testkit`). Not exported from an entry point.
 */
export type FlowRunInternalOptions<TMeta extends FlowMeta = FlowMeta> = FlowRunOptions<TMeta> & {
  /**
   * Applies `optimistic.apply` outside the resource store, for example through
   * React's `useOptimistic`. When set, the store is not used for the optimistic
   * update and nothing is written back on rollback: the owner of the optimistic
   * state (React) discards it when the transition ends.
   */
  applyOptimistic?: (input: unknown) => void;
  /** Replaces `undo.delayMs` of the flow for this run; the outbox sends queued runs with `0`. */
  undoDelayMs?: number;
  /** Called when the undo window ended and the run goes on. */
  onUndoEnd?: () => void;
  /** The outbox sends a run it kept: a rate limit does not end it. */
  resent?: boolean;
  /** Where the outbox shows the update of a run it sends again. */
  shownLayers?: readonly { target: string; id: string }[];
};

export type FlowRunStatus = "success" | "error" | "cancelled";

/**
 * The outcome of a run. Checking `status` narrows it: after
 * `result.status === "success"`, `result.data` is the action's result.
 */
export type FlowRunResult<TResult, TMeta extends FlowMeta = FlowMeta> =
  | (FlowRunResultFields<TMeta> & {
      /**
       * Final outcome of the run. Prefer this over checking `error`, because an
       * action may reject with a falsy value (`throw undefined`).
       */
      status: "success";
      /** What the action returned. */
      data: TResult;
    })
  | (FlowRunResultFields<TMeta> & {
      /**
       * Final outcome of the run. Prefer this over checking `error`, because an
       * action may reject with a falsy value (`throw undefined`).
       */
      status: "error" | "cancelled";
      /**
       * Present when the action succeeded but a post-success step
       * (`invalidate`, `reconcile`, `onSuccess`, `afterSuccess`, ...) failed:
       * the server-side mutation already happened.
       */
      data?: TResult;
    });

/** The fields of `FlowRunResult` that do not depend on `status`. */
export type FlowRunResultFields<TMeta extends FlowMeta = FlowMeta> = {
  flowId: string;
  /**
   * The mutation id the server received for this run (`context.mutationId`
   * in the server action): the key of `idempotency` and of a saga's progress.
   * A run that `coalesce` merged into another one has that run's id.
   */
  mutationId: string;
  /** Number of times the action itself was invoked (0 if `beforeRun` or `optimistic.apply` failed). */
  attempts: number;
  cancelled: boolean;
  /** True when optimistic state was rolled back because the action failed. */
  rolledBack: boolean;
  error?: unknown;
  /**
   * Errors thrown by `onError`, `afterError`, `onSettled`, or `optimistic.rollback`.
   * They never change `status` and never abort the remaining lifecycle hooks.
   */
  hookErrors?: unknown[];
  invalidations?: InvalidateEntry[];
  consistency?: ConsistencyPreset;
  redirectTo?: string;
  optimisticTarget?: string;
  meta: TMeta;
  /**
   * The run failed without an answer from the server and its outbox keeps it:
   * it is sent again later with the same mutation id. `status` is `"error"`.
   */
  queued?: boolean;
};

export type UseFlowRunOptions<TMeta extends FlowMeta = FlowMeta> = {
  flowId?: string;
  retries?: number;
  meta?: Partial<TMeta> & FlowMeta;
};

/**
 * Called when a run of a hook ends, e.g. to show a toast, navigate or call
 * `router.refresh()`. Pass them to the hook (`useFlow(flow, { onSuccess })`)
 * for every run, or to `run(input, { onSuccess })` for one run; the hook's
 * are called first. Each is awaited before `run` resolves.
 *
 * - `onSuccess` when the run succeeded, `onError` when it failed (also when an
 *   outbox queued it: `result.queued`), and `onSettled` after either, and
 *   after a cancelled run.
 * - Not called after the component unmounted or `reset()`, nor when `run`
 *   rejects (a run that could not start). A run goes on after the component
 *   unmounted: use the hooks of the flow (`createFlow({ onError })`) or its
 *   events for what must happen then too.
 * - A callback that throws is logged; it does not change the result.
 */
export type FlowRunCallbacks<TInput, TResult, TMeta extends FlowMeta = FlowMeta> = {
  onSuccess?: (data: TResult, input: TInput, result: Extract<FlowRunResult<TResult, TMeta>, { status: "success" }>) => unknown;
  onError?: (
    error: unknown,
    input: TInput,
    result: Extract<FlowRunResult<TResult, TMeta>, { status: "error" | "cancelled" }> & { status: "error" },
  ) => unknown;
  onSettled?: (result: FlowRunResult<TResult, TMeta>, input: TInput) => unknown;
};

export type UseFlowOptions<TMeta extends FlowMeta = FlowMeta> = {
  store?: ResourceStore;
  events?: MutationEventStore;
  retries?: number;
  generateFlowId?: () => string;
  meta?: Partial<TMeta> & FlowMeta;
  /** Keeps runs until the server answers; see `createMutationOutbox` in `mutaflow/outbox`. */
  outbox?: FlowRunJournal;
  /** Injects faults for development; see `createFaultInjector`. */
  faults?: FaultInjector;
  /**
   * Cancels the runs in flight when the component unmounts. Default: `false`,
   * so a change is saved also when the user goes to another page right after
   * it, with its retries, undo window and invalidations. Set it for work that
   * is of no use without the component, such as a preview.
   */
  cancelOnUnmount?: boolean;
};

/** Options for `useOptimisticFlow`: the optimistic state lives in React, so there is no `store`. */
export type UseOptimisticFlowOptions<TMeta extends FlowMeta = FlowMeta> = Omit<UseFlowOptions<TMeta>, "store"> & {
  /**
   * Loads the data `state` comes from again, when the action does not do it
   * itself (a Next.js Server Action does; an action over HTTP does not).
   * Called after each successful run, and after the outbox sent an entry of
   * the flow. The optimistic update stays, and the run is pending, until the
   * promise it returns resolves, so the saved item does not flicker:
   *
   * ```ts
   * const { revalidate } = useRevalidator(); // React Router
   * useOptimisticFlow(toggleTodoFlow, todos, { refresh: revalidate });
   * // TanStack Router: () => router.invalidate({ sync: true })
   * ```
   *
   * An error it throws is logged; the run has succeeded anyway. A failed run
   * does not call it, except with the code `"invalid_output"`, whose change was
   * made: use `onError` when a failure means the data is stale.
   */
  refresh?: () => unknown;
};

export type UseFlowResult<TInput, TResult, TMeta extends FlowMeta = FlowMeta> = {
  run: (
    input: TInput,
    options?: UseFlowRunOptions<TMeta> & FlowRunCallbacks<TInput, TResult, TMeta>,
  ) => Promise<FlowRunResult<TResult, TMeta>>;
  cancel: (flowId?: string) => void;
  cancelAll: () => void;
  pending: boolean;
  activeCount: number;
  activeFlowIds: string[];
  currentFlowId: string | null;
  stage: FlowStage;
  error: unknown;
  lastResult: TResult | null;
  reset: () => void;
  flow: FlowDefinition<TInput, TResult, TMeta>;
};

export type UseOptimisticFlowResult<TInput, TResult, TState, TMeta extends FlowMeta = FlowMeta> = UseFlowResult<TInput, TResult, TMeta> & {
  /** `state` with the optimistic updates of all in-flight runs applied. */
  state: TState;
};

/** Field names of a form input: the string keys of `TInput`, or any string for untyped input. */
export type FormFieldName<TInput> = TInput extends object ? Extract<keyof TInput, string> : string;

export type FlowFieldErrors<TInput> = { [K in FormFieldName<TInput>]?: string[] };

export type FlowFormStatus = "idle" | "invalid" | "success" | "error" | "cancelled";

/** What `useFlowForm` keeps between submissions (the `useActionState` state). */
export type FlowFormState<TInput, TResult> = {
  /**
   * `invalid`: `parse` or the action rejected the values (see `fieldErrors` / `formErrors`).
   * `error`: the flow failed for another reason (see `error`).
   */
  status: FlowFormStatus;
  result?: TResult;
  error?: unknown;
  fieldErrors: FlowFieldErrors<TInput>;
  formErrors: string[];
  /**
   * Submitted text values. React resets a `<form action>` after every submission,
   * so use them as `defaultValue` to keep what the user typed. Empty after a success.
   */
  values: { [K in FormFieldName<TInput>]?: string };
};

export type UseFlowFormOptions<TInput, TState, TMeta extends FlowMeta = FlowMeta> = UseOptimisticFlowOptions<TMeta> & {
  /**
   * Turns the submitted `FormData` into the flow input. Throw `FlowFormValidationError` (or use `formParser(schema)`) to reject it.
   * Optional for a flow that has its own parser (`defineMutation`); required otherwise.
   */
  parse?(formData: FormData): TInput | Promise<TInput>;
  /** Server data to show optimistic updates on top of, like `useOptimisticFlow`. */
  state?: TState;
  /**
   * Maps a flow error to field errors. By default `FlowFormValidationError` and
   * next-safe-action validation errors are mapped; return `undefined` to fall back to that.
   */
  mapError?(error: unknown): { fieldErrors?: { [field: string]: string[] | undefined }; formErrors?: string[] } | undefined;
  /**
   * The form's server action from `createFormAction` (mutaflow/next/server),
   * so the form works before JavaScript has loaded: until the page is hydrated,
   * `action` posts the form to it and the page comes back with its result in
   * `formState`. After that, submissions run the flow as usual.
   */
  formAction?: (state: FlowFormState<TInput, any>, formData: FormData) => Promise<FlowFormState<TInput, any>>;
  /**
   * With `formAction`: the URL of the page the form is on, for a submission
   * before hydration that lands on another page (React `useActionState` permalink).
   */
  permalink?: string;
};

export type UseFlowFormResult<TInput, TResult, TState, TMeta extends FlowMeta = FlowMeta> = UseFlowResult<TInput, TResult, TMeta> & {
  /** Pass to `<form action={...}>`. Submissions run one after another, like any `useActionState` action. */
  action: (formData: FormData) => void;
  formState: FlowFormState<TInput, TResult>;
  fieldErrors: FlowFieldErrors<TInput>;
  formErrors: string[];
  values: FlowFormState<TInput, TResult>["values"];
  /** `options.state` with in-flight optimistic updates applied. */
  state: TState;
};
