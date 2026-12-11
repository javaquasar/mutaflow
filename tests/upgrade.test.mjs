// Code written for 0.8 that 1.0 no longer runs as it did fails loudly, with
// what to use instead (docs/migration/from-0.8.md), instead of going quiet.
import test from "node:test";
import assert from "node:assert/strict";

import * as mutaflow from "../packages/mutaflow/dist/index.js";
import * as next from "../packages/mutaflow/dist/next.js";
import * as nextServer from "../packages/mutaflow/dist/next/server.js";
import * as nextSafeAction from "../packages/mutaflow/dist/next-safe-action.js";

const { createFlow, runFlow } = mutaflow;

for (const [removed, replacement] of [
  ["afterSuccess", "onSuccess"],
  ["afterError", "onError"],
]) {
  test(`createFlow refuses ${removed}, which 1.0 removed, and names ${replacement}`, () => {
    // Built apart from the call, as JavaScript or a shared config would be: the types do not see it.
    const config = { name: "save", action: async (input) => input, [removed]: () => {} };
    assert.throws(
      () => createFlow(config),
      (error) => error instanceof TypeError && error.message.includes(replacement) && error.message.includes("1.0"),
    );
  });
}

test("the hooks that replace them run", async () => {
  const calls = [];
  const ok = createFlow({ name: "ok", action: async (input) => input, onSuccess: ({ result }) => calls.push(`success ${result.id}`) });
  const failing = createFlow({
    name: "failing",
    action: async () => {
      throw new Error("offline");
    },
    onError: ({ error }) => calls.push(`error ${error.message}`),
  });

  await runFlow(ok, { id: "1" });
  await runFlow(failing, {});
  assert.deepEqual(calls, ["success 1", "error offline"]);
});

test("the names 1.0 removed are not exported, and their replacements are", () => {
  for (const name of [
    "resolveFlowAction",
    "isFlowActionAdapter",
    "getInstalledFaultInjector",
    "unwrapActionResult",
    "deepEqual",
    "defaultIdRegistry",
  ]) {
    assert.equal(name in mutaflow, false, `mutaflow still exports ${name}`);
  }
  for (const name of ["createNextSafeActionAdapter", "NextSafeActionError", "isNextSafeActionError"]) {
    assert.equal(name in next, false, `mutaflow/next still exports ${name}`);
    assert.equal(typeof nextSafeAction[name], "function", `mutaflow/next-safe-action exports ${name}`);
  }
  assert.equal("nextSafeAction" in nextSafeAction, false);
  assert.equal("createNextServerHelpers" in nextServer, false);
  for (const name of ["withFlowContract", "applyFlowContract", "applyNextServerConsistency", "applyNextInvalidations"]) {
    assert.equal(typeof nextServer[name], "function", `mutaflow/next/server exports ${name}`);
  }
  for (const name of ["isActionFailure", "FlowActionError", "createTempId", "resolveTempId", "createIdRegistry", "installFaultInjector"]) {
    assert.equal(typeof mutaflow[name], "function", `mutaflow exports ${name}`);
  }
});
