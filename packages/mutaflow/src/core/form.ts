/**
 * Form helpers shared by the client (`useFlowForm`) and the server.
 */

export type FormFieldErrors = { [field: string]: string[] | undefined };

/**
 * Thrown by a form parser when the submitted values are invalid.
 * `useFlowForm` turns it into `fieldErrors` / `formErrors` without running the flow.
 */
export class FlowFormValidationError extends Error {
  readonly fieldErrors: FormFieldErrors;
  readonly formErrors: string[];

  constructor(errors: { fieldErrors?: FormFieldErrors; formErrors?: string[] }, message = "Invalid form data") {
    super(message);
    this.name = "FlowFormValidationError";
    this.fieldErrors = errors.fieldErrors ?? {};
    this.formErrors = errors.formErrors ?? [];
  }
}

export function isFlowFormValidationError(error: unknown): error is FlowFormValidationError {
  return error instanceof FlowFormValidationError;
}

/**
 * Turns `FormData` into a plain object. A field that appears once becomes a
 * value, a repeated field (checkbox groups, multi-selects) becomes an array.
 * Files are kept as `File` objects.
 */
function setField(target: Record<string, unknown>, key: string, value: unknown) {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

export function formDataToObject(formData: FormData): Record<string, FormDataEntryValue | FormDataEntryValue[]> {
  const output: Record<string, FormDataEntryValue | FormDataEntryValue[]> = {};

  for (const [key, value] of formData.entries()) {
    // React adds `$ACTION_*` fields for server action forms; they are not user input.
    if (key.startsWith("$ACTION_")) {
      continue;
    }

    // Field names are user input: read only own properties, and define them
    // instead of assigning, so "constructor", "toString" or "__proto__" are
    // plain fields and never reach Object.prototype or the object's prototype.
    const existing = Object.prototype.hasOwnProperty.call(output, key) ? output[key] : undefined;

    if (existing === undefined) {
      setField(output, key, value);
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      setField(output, key, [existing, value]);
    }
  }

  return output;
}

/**
 * The text values of a submission, first value per field, to put back in the
 * form after React resets it. Files and React's `$ACTION_*` fields are left out.
 */
export function formTextValues(formData: FormData): Record<string, string> {
  const values: Record<string, string> = {};

  for (const [key, value] of formData.entries()) {
    if (typeof value === "string" && !key.startsWith("$ACTION_") && !Object.prototype.hasOwnProperty.call(values, key)) {
      setField(values, key, value);
    }
  }

  return values;
}

/*
 * Structural subset of Standard Schema v1 (https://standardschema.dev),
 * implemented by zod, valibot, arktype and others. No dependency needed.
 */
type StandardPathSegment = PropertyKey | { readonly key: PropertyKey };

export type StandardSchemaIssue = {
  readonly message: string;
  readonly path?: ReadonlyArray<StandardPathSegment> | undefined;
};

export type StandardSchemaResult<TOutput> =
  { readonly value: TOutput; readonly issues?: undefined } | { readonly issues: ReadonlyArray<StandardSchemaIssue> };

export interface StandardSchemaLike<TOutput = unknown> {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (value: unknown) => StandardSchemaResult<TOutput> | Promise<StandardSchemaResult<TOutput>>;
  };
}

function pathKey(segment: StandardPathSegment | undefined): string | undefined {
  if (segment === undefined) {
    return undefined;
  }

  const key = typeof segment === "object" ? segment.key : segment;
  return typeof key === "symbol" ? undefined : String(key);
}

/** Groups Standard Schema issues by their first path segment. Issues without a path become form errors. */
export function issuesToFormErrors(issues: ReadonlyArray<StandardSchemaIssue>): {
  fieldErrors: FormFieldErrors;
  formErrors: string[];
} {
  const fieldErrors: FormFieldErrors = {};
  const formErrors: string[] = [];

  for (const issue of issues) {
    const field = pathKey(issue.path?.[0]);

    if (field === undefined) {
      formErrors.push(issue.message);
    } else {
      (fieldErrors[field] ??= []).push(issue.message);
    }
  }

  return { fieldErrors, formErrors };
}

/**
 * Builds a `parse` function for `useFlowForm` from a Standard Schema.
 * The flow input type is the schema's output type.
 *
 * ```ts
 * const parse = formParser(z.object({ title: z.string().trim().min(1, "Title is required") }));
 * ```
 */
export function formParser<TOutput>(
  schema: StandardSchemaLike<TOutput>,
  options: { toValue?: (formData: FormData) => unknown } = {},
): (formData: FormData) => Promise<TOutput> {
  const toValue = options.toValue ?? formDataToObject;

  return async (formData) => {
    const result = await schema["~standard"].validate(toValue(formData));

    if (result.issues) {
      throw new FlowFormValidationError(issuesToFormErrors(result.issues));
    }

    return result.value;
  };
}
