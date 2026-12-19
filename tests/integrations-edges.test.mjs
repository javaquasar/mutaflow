// The edges of the integrations: next-safe-action results that carry no data,
// and what the Sentry sink sends for each kind of failure.
import test from "node:test";
import assert from "node:assert/strict";

import { actionFailure, createFlow, createMutationEventStore, FlowActionError, runFlow } from "../packages/mutaflow/dist/index.js";
import {
  getNextSafeActionErrorKind,
  isNextSafeActionError,
  unwrapNextSafeActionResult,
} from "../packages/mutaflow/dist/next-safe-action.js";
import { createSentrySink } from "../packages/mutaflow/dist/sentry.js";

test("next-safe-action: a server error, validation errors and no data each fail with their kind", () => {
  assert.equal(unwrapNextSafeActionResult({ data: { id: "1" } }).id, "1");
  assert.equal(unwrapNextSafeActionResult({ data: null }), null, "null is data");

  const cases = [
    [{ serverError: "Something went wrong" }, "server"],
    [{ validationErrors: { title: { _errors: ["Required"] } } }, "validation"],
    [{}, "missing-data"],
    [{ data: undefined }, "missing-data"],
  ];
  for (const [result, kind] of cases) {
    assert.throws(
      () => unwrapNextSafeActionResult(result),
      (error) => isNextSafeActionError(error) && error.kind === kind && getNextSafeActionErrorKind(error) === kind,
      kind,
    );
  }
  assert.equal(getNextSafeActionErrorKind(new Error("other")), null);
});

function fakeSentry() {
  const sent = { breadcrumbs: [], exceptions: [] };
  return {
    sent,
    sentry: {
      addBreadcrumb: (breadcrumb) => sent.breadcrumbs.push(breadcrumb),
      captureException: (exception, context) => sent.exceptions.push({ exception, context }),
    },
  };
}

test("Sentry: an expected failure is a breadcrumb only; an unexpected one is an issue, without input", async () => {
  const { sent, sentry } = fakeSentry();
  const events = createMutationEventStore({ sinks: [createSentrySink({ sentry })] });

  const declined = createFlow({ name: "pay", action: async () => actionFailure({ message: "Card declined", code: "declined" }) });
  await runFlow(declined, { card: "4242" }, { events });
  assert.equal(sent.exceptions.length, 0, "a returned failure is expected, not a bug");
  const failed = sent.breadcrumbs.find((breadcrumb) => breadcrumb.message === "pay flow:error");
  assert.equal(failed.type, "error");
  assert.equal(failed.data.error, "Card declined");

  const crashed = createFlow({
    name: "pay",
    action: async () => {
      throw "a string, not an Error";
    },
  });
  // A value no id, time or duration in the event can contain by chance.
  await runFlow(crashed, { card: "card-secret-4242" }, { events });
  assert.equal(sent.exceptions.length, 1);
  const [{ exception, context }] = sent.exceptions;
  assert.equal(exception, "a string, not an Error");
  assert.deepEqual(context.tags, { "mutaflow.flow": "pay", "mutaflow.stage": "error" });
  assert.equal(JSON.stringify(context.extra).includes("card-secret"), false, "the input is not sent");
  assert.equal(sent.breadcrumbs.at(-1).data.error, "a string, not an Error");
});

test("Sentry: breadcrumbs can be turned off, and captureError decides per event", async () => {
  const { sent, sentry } = fakeSentry();
  const sink = createSentrySink({ sentry, breadcrumbs: false, captureError: (event) => event.flowName === "important" });
  const events = createMutationEventStore({ sinks: [sink] });
  const fail = (name) =>
    createFlow({
      name,
      action: async () => {
        throw new Error(`${name} broke`);
      },
    });

  await runFlow(fail("minor"), {}, { events });
  await runFlow(fail("important"), {}, { events });
  assert.equal(sent.breadcrumbs.length, 0);
  assert.deepEqual(
    sent.exceptions.map(({ exception }) => exception.message),
    ["important broke"],
  );

  // captureError: true captures expected failures too.
  const all = fakeSentry();
  const allEvents = createMutationEventStore({ sinks: [createSentrySink({ sentry: all.sentry, captureError: true })] });
  await runFlow(createFlow({ name: "pay", action: async () => actionFailure({ message: "Card declined" }) }), {}, { events: allEvents });
  assert.equal(all.sent.exceptions.length, 1);
  assert.ok(all.sent.exceptions[0].exception instanceof FlowActionError);
});
