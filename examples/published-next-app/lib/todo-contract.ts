// Shared by the server action (which applies these invalidations) and the
// client flow (which reports them in events and devtools).
// Keep this module free of "use client" / "use server" so both sides can import it.
import { defineFlowContract } from "mutaflow";
import { consistency } from "mutaflow/next";

export type DemoMode = "fast" | "slow" | "error";

export type CreateTodoInput = {
  title: string;
  mode: DemoMode;
};

export type CreatedTodo = {
  id: string;
  title: string;
  mode: DemoMode;
};

export const createTodoContract = defineFlowContract<CreateTodoInput, CreatedTodo>({
  consistency: ({ result }) =>
    consistency.immediate({
      tags: [
        { kind: "tag", value: "todos.list" },
        { kind: "tag", value: `todos.byId.${result.id}` },
      ],
      paths: [{ kind: "path", value: `/todos/${result.id}` }],
    }),
});
