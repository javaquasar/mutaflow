// Type-level tests: `output`, the schema of what the server action may send.
import { isFlowActionError } from "mutaflow";
import { defineMutation } from "mutaflow/next";
import { createMutationAction } from "mutaflow/next/server";
import { z } from "zod";

type Row = { id: string; name: string; passwordHash: string };
const User = z.object({ id: z.string(), name: z.string() });
type User = z.infer<typeof User>;

const saveUser = defineMutation<{ name: string }, User, "taken">({ name: "saveUser", output: User });

// The handler may return more than the client gets, e.g. a database row.
declare const row: Row;
export const saveUserAction = createMutationAction(saveUser, async () => row, {});

export async function sent() {
  const answer = await saveUserAction({ name: "Ann" });
  // @ts-expect-error the client's type is the schema's, not the row's
  return "passwordHash" in answer ? answer.passwordHash.length : 0;
}

// But not less.
createMutationAction(
  // @ts-expect-error the handler leaves out `name`
  saveUser,
  async () => ({ id: "1" }),
  {},
);

// The schema must give the mutation's result.
// @ts-expect-error `name` is not in the schema
defineMutation<{ name: string }, User>({ name: "saveUser", output: z.object({ id: z.string() }) });

// `invalid_output` is one of mutaflow's own codes.
export function saved(error: unknown): boolean {
  return isFlowActionError(error, saveUser) && error.code === "invalid_output";
}
