// The mutations, shared by the server and the client flows. Keep server code
// out of this module: both sides import it.
import { defineMutation } from "mutaflow/next";
import { z } from "zod";

export type Item = { id: string; name: string; bought: boolean };

export const addItemInput = z.object({ name: z.string().trim().min(1) });
export type AddItemInput = z.infer<typeof addItemInput>;

export const setBoughtInput = z.object({ id: z.string().min(1), bought: z.boolean() });
export type SetBoughtInput = z.infer<typeof setBoughtInput>;

// The tag "items.mutaflow" is the query key ["items", "mutaflow"].
const invalidate = () => [{ kind: "tag", value: "items.mutaflow" } as const];

export const addItem = defineMutation<AddItemInput, Item, "refused">({ name: "addItem", input: addItemInput, invalidate });

export const setBought = defineMutation<SetBoughtInput, Item, "refused" | "not_found">({
  name: "setBought",
  input: setBoughtInput,
  invalidate,
});
