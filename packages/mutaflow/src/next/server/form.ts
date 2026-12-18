import { actionFailure, isActionFailure, type ActionFailure } from "../../core/actionFailure.js";
import { formTextValues, isFlowFormValidationError } from "../../core/form.js";
import type { FlowFormState } from "../../types.js";
import type { ServerActionContext } from "../adapters.js";
import type { Mutation } from "../mutation.js";

/**
 * A server action for `<form action>` through `useActionState`: it takes the
 * state of the last submission and the form, and returns the next state.
 * Pass it to `useFlowForm(flow, { formAction })`.
 */
export type FormAction<TInput, TResult> = (
  state: FlowFormState<TInput, TResult>,
  formData: FormData,
) => Promise<FlowFormState<TInput, TResult>>;

/**
 * Experimental. The form version of a mutation's server action, so the form
 * works before JavaScript has loaded (progressive enhancement).
 *
 * It reads the input from the form with the mutation's schema (`mutation.parse`)
 * and runs `action`, usually the one from `createMutationAction`, so the
 * validation, guards and invalidations are the same. What comes back is the
 * form state: field and form errors with the submitted text, or the result.
 *
 * ```ts
 * "use server";
 * export const createTodoAction = createMutationAction(createTodo, insertTodo, cache);
 * export const createTodoFormAction = createFormAction(createTodo, createTodoAction);
 * ```
 *
 * The call has no mutation id, so `idempotency` does not apply to it. Errors
 * the action throws are rethrown, so `redirect()` and `notFound()` work.
 */
export function createFormAction<TInput, TResult>(
  mutation: Pick<Mutation<TInput, TResult>, "parse">,
  action: (input: TInput, context?: ServerActionContext) => Promise<TResult | ActionFailure<any>>,
): FormAction<TInput, TResult> {
  type State = FlowFormState<TInput, TResult>;

  function invalid(failure: ActionFailure<any>, values: Record<string, string>): State {
    const hasFieldErrors = Object.values(failure.fieldErrors).some((messages) => Array.isArray(messages) && messages.length > 0);

    return {
      status: "invalid",
      error: failure,
      fieldErrors: failure.fieldErrors as State["fieldErrors"],
      // Like useFlowForm: a failure without field or form errors shows its message.
      formErrors: failure.formErrors.length > 0 || hasFieldErrors ? failure.formErrors : [failure.message],
      values: values as State["values"],
    };
  }

  return async function formAction(_state, formData) {
    const values = formTextValues(formData);
    let input: TInput;

    try {
      input = await mutation.parse(formData);
    } catch (error) {
      if (isFlowFormValidationError(error)) {
        return invalid(
          actionFailure({ code: "invalid_input", fieldErrors: error.fieldErrors, formErrors: error.formErrors }),
          values,
        );
      }

      throw error;
    }

    const result = await action(input);

    if (isActionFailure(result)) {
      return invalid(result, values);
    }

    return { status: "success", result: result as TResult, fieldErrors: {}, formErrors: [], values: {} };
  };
}
