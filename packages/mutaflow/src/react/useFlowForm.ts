import { useActionState, useMemo, useSyncExternalStore } from "react";

import { FlowActionError, isActionFailure, isFlowActionError } from "../core/actionFailure.js";
import { formTextValues, isFlowFormValidationError } from "../core/form.js";
import type {
  FlowDefinition,
  FlowFormState,
  FlowMeta,
  FlowRunCallbacks,
  FormFlowDefinition,
  UseFlowFormOptions,
  UseFlowFormResult,
} from "../types.js";
import { useFlowController } from "./useFlow.js";
import { useOptimisticWithOutbox } from "./useOptimisticFlow.js";

// See useOptimisticFlow: `options.state` is the only inference source for TState.
// Without `state` (TState stays `undefined`), any flow state is accepted.
type FlowStateFor<T> = [T] extends [undefined] ? any : [T][T extends any ? 0 : never];

type MappedErrors = { fieldErrors?: { [field: string]: string[] | undefined }; formErrors?: string[] };

// Shown while a submission runs, so the last one's errors are not: they may no longer apply.
const noFieldErrors = Object.freeze({});
const noFormErrors: string[] = Object.freeze([]) as unknown as string[];

const initialFormState = Object.freeze({ status: "idle", fieldErrors: noFieldErrors, formErrors: noFormErrors, values: {} });
const noFormAction = async (state: any) => state;
// False while the server renders and while the page hydrates, true after.
const subscribeNever = () => () => {};
const isHydrated = () => true;
const isServer = () => false;

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/**
 * Reads next-safe-action validation errors in both shapes it produces:
 * flattened (`{ formErrors, fieldErrors }`) and formatted (`{ _errors, field: { _errors } }`).
 */
function fromValidationErrors(validationErrors: unknown): MappedErrors | undefined {
  if (!validationErrors || typeof validationErrors !== "object") {
    return undefined;
  }

  const source = validationErrors as Record<string, unknown>;

  if ("fieldErrors" in source || "formErrors" in source) {
    const fieldErrors: Record<string, string[]> = {};

    for (const [field, messages] of Object.entries((source.fieldErrors ?? {}) as Record<string, unknown>)) {
      if (isStringArray(messages) && messages.length > 0) {
        fieldErrors[field] = messages;
      }
    }

    return { fieldErrors, formErrors: isStringArray(source.formErrors) ? source.formErrors : [] };
  }

  const fieldErrors: Record<string, string[]> = {};

  for (const [field, value] of Object.entries(source)) {
    if (field === "_errors") {
      continue;
    }

    const messages = value && typeof value === "object" ? (value as { _errors?: unknown })._errors : undefined;

    if (isStringArray(messages) && messages.length > 0) {
      fieldErrors[field] = messages;
    }
  }

  return { fieldErrors, formErrors: isStringArray(source._errors) ? source._errors : [] };
}

function defaultMapError(error: unknown): MappedErrors | undefined {
  if (isFlowFormValidationError(error)) {
    return { fieldErrors: error.fieldErrors, formErrors: error.formErrors };
  }

  // Returned by the Server Action as actionFailure(...). A failure without
  // field or form errors still shows its message as a form error.
  if (isFlowActionError(error)) {
    const hasFieldErrors = Object.values(error.fieldErrors).some((messages) => Array.isArray(messages) && messages.length > 0);
    const formErrors = error.formErrors.length > 0 || hasFieldErrors ? error.formErrors : [error.message];
    return { fieldErrors: error.fieldErrors, formErrors };
  }

  // NextSafeActionError, detected by shape so this module does not import the adapters.
  if (error && typeof error === "object" && (error as { kind?: unknown }).kind === "validation") {
    return fromValidationErrors((error as { details?: { validationErrors?: unknown } }).details?.validationErrors);
  }

  return undefined;
}

/**
 * Runs a flow from a `<form action>` through React `useActionState`.
 *
 * - `parse` turns `FormData` into the flow input. A `FormFlowDefinition` (the
 *   flow from `defineMutation(...).client(...)`) brings its own. When it throws
 *   `FlowFormValidationError` (see `formParser(schema)`), the flow does not run and
 *   `fieldErrors` / `formErrors` are set.
 * - Validation errors from the action (next-safe-action, or anything `mapError`
 *   recognizes) end up in `fieldErrors` too.
 * - While a submission runs, `fieldErrors` and `formErrors` are empty: the last
 *   submission's errors may no longer apply. `formState` still has them.
 * - `values` keeps the submitted text, because React resets the form after each submission.
 * - With `state`, optimistic updates work like `useOptimisticFlow`.
 *
 * - With `formAction` (from `createFormAction`), the form works before
 *   JavaScript has loaded: until the page is hydrated, it posts to that server
 *   action, and the page comes back with the result in `formState`.
 *
 * ```tsx
 * const form = useFlowForm(createTodoFlow, { parse: formParser(todoSchema), state: todos, events });
 * <form action={form.action}>
 *   <input name="title" defaultValue={form.values.title} />
 *   {form.fieldErrors.title?.map((message) => <p key={message}>{message}</p>)}
 * </form>
 * ```
 */
export function useFlowForm<TInput, TResult, TState = undefined, TMeta extends FlowMeta = FlowMeta>(
  flow: FormFlowDefinition<TInput, TResult, TMeta, FlowStateFor<TState>>,
  options?: UseFlowFormOptions<TInput, TState, TMeta> & FlowRunCallbacks<TInput, TResult, TMeta>,
): UseFlowFormResult<TInput, TResult, TState, TMeta>;
export function useFlowForm<TInput, TResult, TState = undefined, TMeta extends FlowMeta = FlowMeta>(
  flow: FlowDefinition<TInput, TResult, TMeta, FlowStateFor<TState>>,
  options: UseFlowFormOptions<TInput, TState, TMeta> &
    Required<Pick<UseFlowFormOptions<TInput, TState, TMeta>, "parse">> &
    FlowRunCallbacks<TInput, TResult, TMeta>,
): UseFlowFormResult<TInput, TResult, TState, TMeta>;
export function useFlowForm<TInput, TResult, TState = undefined, TMeta extends FlowMeta = FlowMeta>(
  flow: FlowDefinition<TInput, TResult, TMeta, FlowStateFor<TState>> & Partial<Pick<FormFlowDefinition<TInput, TResult>, "parse">>,
  options: UseFlowFormOptions<TInput, TState, TMeta> & FlowRunCallbacks<TInput, TResult, TMeta> = {},
): UseFlowFormResult<TInput, TResult, TState, TMeta> {
  const parse = options.parse ?? flow.parse;

  if (!parse) {
    throw new Error("useFlowForm: pass `parse` in the options, or a flow that has one (see defineMutation).");
  }

  const apply = flow.config.optimistic?.apply;
  const optimistic = Boolean(apply) && options.state !== undefined;
  const [optimisticState, execute] = useOptimisticWithOutbox(flow, options.state as TState, options.outbox, optimistic);

  const mutation = useFlowController(flow, options, {
    optimistic,
    execute,
  });

  type State = FlowFormState<TInput, TResult>;
  type Fields = State["fieldErrors"];
  type Values = State["values"];

  function failure(error: unknown, values: Record<string, string>, cancelled = false): State {
    const mapped = cancelled ? undefined : (options.mapError?.(error) ?? defaultMapError(error));

    return {
      status: cancelled ? "cancelled" : mapped ? "invalid" : "error",
      error,
      fieldErrors: (mapped?.fieldErrors ?? {}) as Fields,
      formErrors: mapped?.formErrors ?? [],
      values: values as Values,
    };
  }

  const [formState, action, actionPending] = useActionState<State, FormData>(
    async (_previous, formData) => {
      const values = formTextValues(formData);
      let input: TInput;

      try {
        input = await parse(formData);
      } catch (error) {
        return failure(error, values);
      }

      try {
        const result = await mutation.run(input);

        if (result.status === "success") {
          return { status: "success", result: result.data, fieldErrors: {}, formErrors: [], values: {} };
        }

        return failure(result.error, values, result.status === "cancelled");
      } catch (error) {
        return failure(error, values);
      }
    },
    initialFormState as State,
  );

  // Before hydration the form posts to the server action, which React can
  // render as a plain HTML form (progressive enhancement).
  const [serverFormState, serverAction, serverPending] = useActionState<State, FormData>(
    options.formAction ?? noFormAction,
    initialFormState as State,
    options.permalink,
  );
  const hydrated = useSyncExternalStore(subscribeNever, isHydrated, isServer);
  const progressive = Boolean(options.formAction) && !hydrated;
  // A submission before hydration ran on the server; once the flow has run, its state is the newer one.
  const shown = formState.status === "idle" ? serverFormState : formState;
  // Errors cross the server boundary as plain failures; give them the shape the flow reports.
  const shownFormState = useMemo(
    () => (isActionFailure(shown.error) ? { ...shown, error: new FlowActionError(shown.error) } : shown),
    [shown],
  );

  // While the action is pending, the controller's own state updates are part of
  // the same transition and not rendered yet, so report the in-flight stage here.
  const pending = actionPending || serverPending || mutation.pending;
  const stage = actionPending ? (optimistic ? "optimistic" : "running") : serverPending ? "running" : mutation.stage;

  return {
    ...mutation,
    pending,
    stage,
    action: progressive ? serverAction : action,
    formState: shownFormState,
    fieldErrors: actionPending || serverPending ? (noFieldErrors as Fields) : shownFormState.fieldErrors,
    formErrors: actionPending || serverPending ? noFormErrors : shownFormState.formErrors,
    values: shownFormState.values,
    state: optimisticState,
  };
}
