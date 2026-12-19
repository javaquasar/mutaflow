"use server";

import { actionFailure } from "mutaflow";
import { createFormAction } from "mutaflow/next/server";

// The cache bindings (`updateTag` gives `consistency.immediate`
// read-your-own-writes on Next.js 16), the user, the audit log and the
// handling of unexpected errors come from the action client.
import { action, rateLimiter } from "../lib/action-client";
import { deleteTodo as removeTodo, insertTodo, setTodoDone, titleExists } from "../lib/data";
import { createTodo, deleteTodo, toggleTodo, type CreatedTodo, type CreateTodoInput } from "../lib/todos.mutation";

// action.mutation validates the input with the shared schema (an empty
// title comes back as a field error without running the handler), then applies
// the contract after the handler succeeds.
//
// Expected failures are returned, not thrown: in production Next.js replaces
// the message of a thrown error, so the form could not show it. Nothing is
// invalidated for a failure.
//
// The form retries once (`retries: 1`). If the response of the first call is
// lost after the todo was inserted, the retry carries the same mutation id and
// gets the stored result: no second todo, and no "already exists" error.
//
// Each user may create 5 todos per 10 seconds. The client flow waits out the
// limit (`waitOnRateLimit`, lib/flows.ts): a sixth todo stays on screen as
// pending and is sent when the window allows it.
export const createTodoAction = action.mutation(
  createTodo,
  async (input) => {
    // Try the title "simulate outage": the handler throws, as it would with
    // the database down, and the action client's handleError answers.
    if (input.title === "simulate outage") {
      throw new Error("Simulated database outage");
    }

    if (await titleExists(input.title)) {
      return actionFailure<CreateTodoInput, "title_taken">({
        code: "title_taken",
        fieldErrors: { title: [`"${input.title}" already exists`] },
      });
    }

    await new Promise((resolve) => setTimeout(resolve, 400));

    const todo = await insertTodo(input.title);
    const created: CreatedTodo = { id: todo.id, title: todo.title };

    return created;
  },
  {
    // Per user and per action: the limiter keys each action's calls apart.
    rateLimit: { limiter: rateLimiter, limit: 5, windowMs: 10_000, key: (_input, _call, { user }) => user.id },
    onApplied: (summary) => {
      console.log(
        "[mutaflow] applied",
        JSON.stringify({
          updatedTags: summary.updatedTags,
          revalidatedTags: summary.revalidatedTags,
          revalidatedPaths: summary.revalidatedPaths,
        }),
      );
    },
  },
);

// The same mutation for the form before JavaScript has loaded: it posts here,
// and the page comes back with the new todo or the field errors. Validation,
// the duplicate check and the invalidations are those of createTodoAction.
export const createTodoFormAction = createFormAction(createTodo, createTodoAction);

// Called for the first and the newest click per todo: the client flow skips the
// clicks in between (concurrency "latest", see lib/flows.ts).
export const toggleTodoAction = action.mutation(toggleTodo, async (input) => {
  const todo = await setTodoDone(input.id, input.done);

  if (!todo) {
    return actionFailure({ code: "not_found", formErrors: ["This todo no longer exists"] });
  }

  return { id: todo.id, done: todo.done };
});

// Called only after the undo window of the client flow has passed (see
// lib/flows.ts): an undone delete never reaches the server.
export const deleteTodoAction = action.mutation(deleteTodo, async (input) => {
  if (!(await removeTodo(input.id))) {
    return actionFailure({ code: "not_found", formErrors: ["This todo no longer exists"] });
  }

  return { id: input.id };
});
