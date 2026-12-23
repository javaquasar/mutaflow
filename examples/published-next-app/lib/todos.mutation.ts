// The mutation, defined once for both sides: the server action validates the
// input and refreshes the cache with it, and the client flow reads the form
// with it and reports the same invalidations in its events.
// Keep this module free of "use client" / "use server" so both can import it.
import { consistency, defineMutation, tags } from "mutaflow/next";
import { z } from "zod";

const createTodoInput = z.object({
  title: z.string().trim().min(1, "Title is required"),
  // Only for the demo: how the server should answer.
  mode: z.enum(["fast", "slow", "error"]),
});

export type CreateTodoInput = z.infer<typeof createTodoInput>;
export type DemoMode = CreateTodoInput["mode"];
export type CreatedTodo = { id: string; title: string };

export const createTodo = defineMutation<CreateTodoInput, CreatedTodo>({
  name: "createTodo",
  input: createTodoInput,
  // `immediate`: the user sees their own todo as soon as the action returns.
  consistency: consistency.immediate({ tags: [tags.todos.list()] }),
});
