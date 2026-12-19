// Type-level tests: getFormErrors types the field names from the mutation.
import { getFormErrors } from "mutaflow";
import { defineMutation } from "mutaflow/next";

const createTodo = defineMutation<{ title: string; due: string }, { id: string }>({ name: "createTodo" });

export function fields(error: unknown) {
  const typed = getFormErrors(error, createTodo);
  const title: string[] | undefined = typed?.fieldErrors.title;
  // @ts-expect-error not a field of createTodo
  void typed?.fieldErrors.body;

  const loose = getFormErrors(error);
  const any: string[] | undefined = loose?.fieldErrors.whatever;
  const form: string[] | undefined = loose?.formErrors;
  return { title, any, form };
}
