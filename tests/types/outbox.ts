// Type-level tests: whose changes the outbox sends, and their version.
import { createFlow } from "mutaflow";
import { createMemoryOutboxStorage, createMutationOutbox, type OutboxEntry } from "mutaflow/outbox";

const flow = createFlow({ name: "save", action: async (input: { title: string }) => input.title });
const base = { storage: createMemoryOutboxStorage(), flows: [flow] };

createMutationOutbox({
  ...base,
  owner: () => (Math.random() > 0.5 ? "ann" : null),
  version: 2,
  upgrade: ({ input, version }) => ({ heading: (input as { title: string }).title, from: version?.toFixed() }),
  onFailure: (entry: OutboxEntry, error: unknown) => console.error(entry.input, error),
});

// @ts-expect-error a function, so that a sign-in is seen without a page load
createMutationOutbox({ ...base, owner: "ann" });

// @ts-expect-error versions are compared as numbers
createMutationOutbox({ ...base, version: "2" });

const outbox = createMutationOutbox(base);
export const owner: string | undefined = outbox.getSnapshot()[0]?.owner;
export const others: Promise<number> = outbox.flush().then((result) => result.otherOwners);
