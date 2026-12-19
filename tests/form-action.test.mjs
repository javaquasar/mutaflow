// createFormAction: a mutation's server action as a `<form action>` that works
// before JavaScript has loaded. It returns the state useFlowForm shows.
import test from "node:test";
import assert from "node:assert/strict";

import { actionFailure } from "../packages/mutaflow/dist/index.js";
import { defineMutation } from "../packages/mutaflow/dist/next.js";
import { createFormAction, createMutationAction } from "../packages/mutaflow/dist/next/server.js";

const titleSchema = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) =>
      typeof value?.title === "string" && value.title.trim()
        ? { value: { title: value.title.trim() } }
        : { issues: [{ message: "Title is required", path: ["title"] }] },
  },
};
const createTodo = defineMutation({ name: "createTodo", input: titleSchema });
const idle = { status: "idle", fieldErrors: {}, formErrors: [], values: {} };

function form(fields) {
  const formData = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    formData.append(key, value);
  }
  return formData;
}

test("invalid input comes back as field errors with the submitted text, and the action does not run", async () => {
  let calls = 0;
  const formAction = createFormAction(createTodo, async () => {
    calls += 1;
    return { id: "1" };
  });

  const state = await formAction(idle, form({ title: "   ", note: "keep me", $ACTION_ID_abc: "" }));

  assert.equal(calls, 0);
  assert.equal(state.status, "invalid");
  assert.deepEqual(state.fieldErrors, { title: ["Title is required"] });
  assert.deepEqual(state.formErrors, []);
  assert.deepEqual(state.values, { title: "   ", note: "keep me" }, "React's own fields are left out");
  assert.equal(state.error.code, "invalid_input");
  assert.deepEqual(JSON.parse(JSON.stringify(state)), state, "the state crosses the server boundary as plain data");
});

test("a returned failure becomes field and form errors; one with only a message shows it as a form error", async () => {
  const taken = createFormAction(createTodo, async (input) =>
    actionFailure({ code: "conflict", fieldErrors: { title: [`"${input.title}" already exists`] } }),
  );
  const missing = createFormAction(createTodo, async () => actionFailure({ code: "not_found", message: "Gone" }));

  const first = await taken(idle, form({ title: " Milk " }));
  assert.equal(first.status, "invalid");
  assert.deepEqual(first.fieldErrors, { title: ['"Milk" already exists'] }, "the action gets the parsed input");
  assert.deepEqual(first.formErrors, []);
  assert.deepEqual(first.values, { title: " Milk " });
  assert.equal(first.error.code, "conflict");

  const second = await missing(idle, form({ title: "Milk" }));
  assert.deepEqual(second.formErrors, ["Gone"]);
});

test("a success returns the result and empties the values, so the form resets", async () => {
  const formAction = createFormAction(createTodo, async (input) => ({ id: "7", title: input.title }));

  assert.deepEqual(await formAction(idle, form({ title: "Bread" })), {
    status: "success",
    result: { id: "7", title: "Bread" },
    fieldErrors: {},
    formErrors: [],
    values: {},
  });
});

test("an error the action throws is rethrown, so redirect() and notFound() work", async () => {
  const redirect = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/todos;307;" });
  const formAction = createFormAction(createTodo, async () => {
    throw redirect;
  });

  await assert.rejects(formAction(idle, form({ title: "Bread" })), (error) => error === redirect);
});

test("with createMutationAction, the guards run: ctx refusing the call is a form error", async () => {
  let inserted = 0;
  const action = createMutationAction(
    createTodo,
    async (input, _context, { user }) => {
      inserted += 1;
      return { id: "1", title: input.title, by: user };
    },
    {},
    { ctx: () => actionFailure({ code: "unauthorized", message: "Sign in first." }) },
  );
  const formAction = createFormAction(createTodo, action);

  const state = await formAction(idle, form({ title: "Bread" }));

  assert.equal(inserted, 0);
  assert.equal(state.status, "invalid");
  assert.deepEqual(state.formErrors, ["Sign in first."]);
  assert.equal(state.error.code, "unauthorized");
});

test("getFormErrors reads every kind of failed submission, and nothing else", async () => {
  const { FlowActionError, FlowFormValidationError, getFormErrors } = await import("../packages/mutaflow/dist/index.js");

  assert.deepEqual(getFormErrors(new FlowActionError({ fieldErrors: { title: ["Taken"] } })), {
    fieldErrors: { title: ["Taken"] },
    formErrors: [],
  });
  assert.deepEqual(
    getFormErrors(actionFailure({ code: "not_found", message: "Gone" })),
    { fieldErrors: {}, formErrors: ["Gone"] },
    "a plain failure, as the server returns it; its message as a form error",
  );
  assert.deepEqual(getFormErrors(new FlowFormValidationError({ formErrors: ["Check the form"] })), {
    fieldErrors: {},
    formErrors: ["Check the form"],
  });
  assert.deepEqual(
    getFormErrors({ kind: "validation", details: { validationErrors: { _errors: ["Bad"], title: { _errors: ["Short"] } } } }),
    { fieldErrors: { title: ["Short"] }, formErrors: ["Bad"] },
    "next-safe-action, formatted",
  );
  assert.equal(getFormErrors(new Error("boom")), undefined);
  assert.equal(getFormErrors(undefined), undefined);
  assert.deepEqual(
    getFormErrors(new FlowActionError({ message: "x" }), createTodo),
    { fieldErrors: {}, formErrors: ["x"] },
    "the mutation only types it",
  );
});
