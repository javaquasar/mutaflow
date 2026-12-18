// Shared by the server action and the client flow: the name, the input schema
// and the cache contract of the mutation are declared once, here.
// Keep this module free of "use client" / "use server" so both sides can import it.
import { z } from "zod";

import { consistency, createInvalidationRegistry, defineMutation, definePaths, defineTags } from "mutaflow/next";

export const createTodoInput = z.object({
  title: z.string().trim().min(1, "Title is required"),
});

export type CreateTodoInput = z.infer<typeof createTodoInput>;

export type CreatedTodo = {
  id: string;
  title: string;
};

export const todoInvalidation = createInvalidationRegistry({
  tags: defineTags((tags) => ({
    todos: {
      list: () => tags.todos.list(),
      byId: (id: string) => tags.todos.byId(id),
    },
  })),
  paths: definePaths((paths) => ({
    todos: {
      byId: (id: string) => paths.todos(id),
    },
  })),
});

// The third type argument lists the failure codes the server action may return
// besides mutaflow's own: the handler cannot return another, and
// isFlowActionError(error, createTodo) types error.code on the client.
export const createTodo = defineMutation<CreateTodoInput, CreatedTodo, "title_taken">({
  // A stable name for events, devtools and monitoring. Function names can be
  // minified in production builds.
  name: "createTodoAction",
  // Validated in the form before the flow runs, and again on the server.
  input: createTodoInput,
  consistency: ({ result }) =>
    consistency.immediate({
      tags: [todoInvalidation.tags.todos.list(), todoInvalidation.tags.todos.byId(result.id)],
      paths: [todoInvalidation.paths.todos.byId(result.id)],
    }),
});

export const toggleTodoInput = z.object({
  id: z.string().min(1),
  done: z.boolean(),
});

export type ToggleTodoInput = z.infer<typeof toggleTodoInput>;

export type ToggledTodo = {
  id: string;
  done: boolean;
};

export const toggleTodo = defineMutation<ToggleTodoInput, ToggledTodo, "not_found">({
  name: "toggleTodoAction",
  input: toggleTodoInput,
  consistency: ({ result }) =>
    consistency.immediate({
      tags: [todoInvalidation.tags.todos.list(), todoInvalidation.tags.todos.byId(result.id)],
    }),
});

export const deleteTodoInput = z.object({
  id: z.string().min(1),
});

export type DeleteTodoInput = z.infer<typeof deleteTodoInput>;

export const deleteTodo = defineMutation<DeleteTodoInput, { id: string }, "not_found">({
  name: "deleteTodoAction",
  input: deleteTodoInput,
  consistency: ({ result }) =>
    consistency.immediate({
      tags: [todoInvalidation.tags.todos.list(), todoInvalidation.tags.todos.byId(result.id)],
    }),
});
