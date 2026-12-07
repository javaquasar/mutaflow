"use client";

import { createMutationEventStore } from "mutaflow";

export type ClientTodo = {
  id: string;
  title: string;
  done: boolean;
  pending?: boolean;
};

// Mutation events for the status line and devtools. Todo data itself comes
// from the Server Component; optimistic items live in React's useOptimistic.
export const events = createMutationEventStore();
