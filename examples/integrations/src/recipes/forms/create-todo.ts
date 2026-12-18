// What both form recipes share: the mutation, declared once for the server
// action and the client flow, as in a Next.js app (lib/todos.mutation.ts).
import { z } from "zod";
import { optimistic, type ActionFailure } from "mutaflow";
import { defineMutation } from "mutaflow/next";

export const createTodoInput = z.object({ title: z.string().trim().min(1, "Title is required") });
export type CreateTodoInput = z.infer<typeof createTodoInput>;
export type Todo = { id: string; title: string; pending?: boolean };

export const createTodo = defineMutation<CreateTodoInput, Todo, "title_taken">({ name: "createTodo", input: createTodoInput });

/** The client flow for the server action (the app passes its action from "use server"; tests a fake). */
export function createTodoFlowFor(serverAction: (input: CreateTodoInput) => Promise<Todo | ActionFailure<CreateTodoInput>>) {
  return createTodo.client(serverAction, {
    optimistic: optimistic.insert<CreateTodoInput, Todo>({
      item: (input) => ({ id: `temp-${input.title}`, title: input.title, pending: true }),
    }),
  });
}

export type CreateTodoFlow = ReturnType<typeof createTodoFlowFor>;
