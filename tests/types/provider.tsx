// <MutaflowProvider>, and the hooks without the settings it brings.
import { createFlow, createMutationEventStore, createResourceStore, defineResource } from "mutaflow";
import { createMemoryOutboxStorage, createMutationOutbox } from "mutaflow/outbox";
import { MutaflowProvider, useFlow, useFlowState, useMutationState, useOutbox, useResource, type MutaflowSettings } from "mutaflow/react";

const numbers = defineResource<number[]>("numbers");
const flow = createFlow({ name: "add", action: async (input: number) => ({ id: input }) });
const events = createMutationEventStore();
const settings: MutaflowSettings = {
  store: createResourceStore(),
  events,
  outbox: createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [flow] }),
  retries: 1,
};

export function Child() {
  const list: number[] | undefined = useResource(numbers);
  const id: number | undefined = useMutationState(flow).latest?.input;
  const pending: number = useOutbox().pending;
  const stages = [useFlowState(), useFlowState("add"), useFlowState(events), useFlowState(events, "add")];
  const { run } = useFlow(flow);
  // @ts-expect-error a stage is read by the name of the flow
  useFlowState(1);
  return (
    <button onClick={() => void run(1)}>
      {list?.length} {id} {pending} {stages.join()}
    </button>
  );
}

export const app = (
  <MutaflowProvider {...settings}>
    <Child />
  </MutaflowProvider>
);

// @ts-expect-error the callbacks belong to a hook
export const wrong = <MutaflowProvider onSuccess={() => {}} />;
