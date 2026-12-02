// Shared by the server action (which applies these invalidations) and the
// client flow (which reports them in events and devtools).
// Keep this module free of "use client" / "use server" so both sides can import it.
import { defineFlowContract } from "mutaflow";
import { consistency, createInvalidationRegistry, definePaths, defineTags } from "mutaflow/next";

export type CreateTodoInput = {
  title: string;
};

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

export const createTodoContract = defineFlowContract<CreateTodoInput, CreatedTodo>({
  consistency: ({ result }) =>
    consistency.immediate({
      tags: [
        todoInvalidation.tags.todos.list(),
        todoInvalidation.tags.todos.byId(result.id),
      ],
      paths: [todoInvalidation.paths.todos.byId(result.id)],
    }),
});
