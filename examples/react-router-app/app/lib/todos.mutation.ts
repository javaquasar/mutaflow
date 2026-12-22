// The mutations of the page, shared by the routes that answer them and by the
// client flows. Keep server code out of this module: both sides import it.
import { defineMutation, paths } from "mutaflow/next";
import { z } from "zod";

export type Todo = { id: string; title: string; done: boolean; version: number };

const title = z.string().trim().min(1, "Title is required");

const createTodoInput = z.object({ title });
export type CreateTodoInput = z.infer<typeof createTodoInput>;

// The third type argument lists the failure codes the handler may return.
export const createTodo = defineMutation<CreateTodoInput, Todo, "title_taken">({
  name: "createTodo",
  input: createTodoInput,
  invalidate: () => [paths.todos()],
});

const toggleTodoInput = z.object({ id: z.string().min(1), done: z.boolean() });
export type ToggleTodoInput = z.infer<typeof toggleTodoInput>;

export const toggleTodo = defineMutation<ToggleTodoInput, Todo, "not_found">({
  name: "toggleTodo",
  input: toggleTodoInput,
  invalidate: () => [paths.todos()],
});

const renameTodoInput = z.object({ id: z.string().min(1), title, version: z.number().int() });
export type RenameTodoInput = z.infer<typeof renameTodoInput>;

// Carries the version the user edited: an edit of a todo that changed
// meanwhile comes back as a conflict instead of overwriting it.
export const renameTodo = defineMutation<RenameTodoInput, Todo, "not_found">({
  name: "renameTodo",
  input: renameTodoInput,
  version: { read: (input) => input.version, write: (input, version) => ({ ...input, version: Number(version) }) },
  invalidate: () => [paths.todos()],
});
