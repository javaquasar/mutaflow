import { createTestStore, expectEvents, expectReconciled, runFlowAndCollectEvents } from "@mutaflow/testkit";

import { todosResource } from "./createTodoFlow";
import { createTodoSafeFlow } from "./createTodoSafeActionFlow";

async function verifyCreateTodoSafeFlow() {
  const testStore = createTestStore({
    [todosResource]: [],
  });

  const run = await runFlowAndCollectEvents(
    createTodoSafeFlow,
    { title: "Ship Mutaflow" },
    testStore,
  );

  expectEvents(run, [
    "flow:start",
    "flow:optimistic-applied",
    "flow:reconciled",
    "flow:success",
  ]);

  expectReconciled(run, todosResource, [
    { id: "safe-ship-mutaflow", title: "Ship Mutaflow", pending: false },
  ]);
}

void verifyCreateTodoSafeFlow();
