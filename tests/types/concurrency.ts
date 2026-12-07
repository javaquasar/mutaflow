// Type-level tests: the concurrency key is typed by the flow input.
import { createFlow, isMutationSkippedError, runFlow, type FlowConcurrency } from "mutaflow";
import { defineMutation } from "mutaflow/next";

type ToggleInput = { id: string; done: boolean };

createFlow({
  action: async (input: ToggleInput) => input.done,
  concurrency: { mode: "queue", key: (input) => input.id },
});

createFlow({
  action: async (input: ToggleInput) => input.done,
  concurrency: "drop",
});

createFlow({
  action: async (input: ToggleInput) => input.done,
  // @ts-expect-error the key reads the flow input
  concurrency: { mode: "latest", key: (input) => input.missing },
});

createFlow({
  action: async (input: ToggleInput) => input.done,
  // @ts-expect-error unknown mode
  concurrency: "debounce",
});

const toggle = defineMutation<ToggleInput, boolean>({ name: "toggleTodo" });
const toggleFlow = toggle.client(async (input) => input.done, {
  concurrency: { mode: "queue", key: (input) => input.id },
});

export async function runToggle() {
  const result = await runFlow(toggleFlow, { id: "1", done: true });

  if (result.status === "cancelled" && isMutationSkippedError(result.error)) {
    const reason: "busy" | "superseded" = result.error.reason;
    return reason;
  }

  return result.data;
}

export const reusable: FlowConcurrency<ToggleInput> = { mode: "latest", key: (input) => input.id };
