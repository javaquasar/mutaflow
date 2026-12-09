// The floating devtools: one line near the root of the app, in development
// only. The button in the corner counts runs going and failed; it opens the
// timeline, fault injection, time travel and the outbox.
import { createFaultInjector, createFlow, createMutationEventStore, installFaultInjector } from "mutaflow";
import { createIndexedDbOutboxStorage, createMutationOutbox } from "mutaflow/outbox";
import { MutaflowDevtools } from "@mutaflow/devtools";
import type { ReactNode } from "react";

import { toggleTodoAction } from "./todos";

export const events = createMutationEventStore();
export const faults = createFaultInjector();
installFaultInjector(faults); // every runFlow of the page consults it

const toggleTodo = createFlow({ name: "toggleTodo", action: toggleTodoAction });
export const outbox = createMutationOutbox({ storage: createIndexedDbOutboxStorage(), flows: [toggleTodo], events });

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      {process.env.NODE_ENV === "development" ? (
        <MutaflowDevtools store={events} faults={faults} outbox={outbox} position="bottom-left" />
      ) : null}
    </>
  );
}
