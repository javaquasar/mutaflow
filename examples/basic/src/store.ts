import { createMutationEventStore, createResourceStore } from "mutaflow";

import { todosResource, type Todo } from "./createTodoFlow";

export const store = createResourceStore({
  [todosResource]: [] as Todo[],
});

export const events = createMutationEventStore();
