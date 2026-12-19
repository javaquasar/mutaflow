/**
 * Turns the error of a failed submission into form errors. Shared by
 * `useFlowForm`, `createFormAction` and apps with their own form library.
 * No directive: client and server code import it.
 */
import { isActionFailure, isFlowActionError, type FailureSource } from "./actionFailure.js";
import { isFlowFormValidationError } from "./form.js";
import type { FormFieldName } from "../types.js";

/** Errors for a form: messages per field, and for the whole form. */
export type FormErrors<TInput = unknown> = {
  fieldErrors: { [K in FormFieldName<TInput>]?: string[] };
  formErrors: string[];
};

type MappedErrors = FormErrors<any>;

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

/**
 * The errors of a failed submission, ready for a form: `fieldErrors` by field
 * and `formErrors` for the whole form. It reads a server failure
 * (`actionFailure`, a `FlowActionError`), a `FlowFormValidationError` from
 * `formParser`, and next-safe-action validation errors; for anything else it
 * returns `undefined`. A failure without field or form errors gives its
 * message as a form error. Pass the mutation to type the field names.
 *
 * ```ts
 * const errors = getFormErrors(result.error, createTodo);
 * errors?.fieldErrors.title?.forEach((message) => setError("title", { message }));
 * ```
 */
export function getFormErrors(error: unknown): FormErrors | undefined;
export function getFormErrors<TInput, TCode extends string>(
  error: unknown,
  mutation: FailureSource<TInput, TCode>,
): FormErrors<TInput> | undefined;
export function getFormErrors(error: unknown, _mutation?: unknown): FormErrors | undefined {
  if (isFlowFormValidationError(error)) {
    return { fieldErrors: error.fieldErrors, formErrors: error.formErrors };
  }

  // Returned by the Server Action as actionFailure(...). A failure without
  // field or form errors still shows its message as a form error.
  if (isFlowActionError(error) || isActionFailure(error)) {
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
