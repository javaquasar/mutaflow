// Type-level tests: compiled with `tsc -p tests/types` (part of `npm run typecheck`).
// Every `@ts-expect-error` must hit a real error, otherwise tsc fails.
import {
  createFlow,
  createResourceStore,
  defineResource,
  optimistic,
  runFlow,
  type FlowDefinition,
} from "mutaflow";
import { useOptimisticFlow, useResource } from "mutaflow/react";
import { createTestStore, expectResource } from "@mutaflow/testkit";

type Todo = { id: string; title: string; pending?: boolean };
type User = { name: string };
type CreateTodoInput = { title: string };

const todosResource = defineResource<Todo[]>("todos:list");
const usersResource = defineResource<User[]>("users:list");

const createTodo = async (input: CreateTodoInput) => ({ id: "todo-1", title: input.title });

// --- store ------------------------------------------------------------------

const store = createResourceStore();
store.register(todosResource, []);
const maybeTodos: Todo[] | undefined = store.get(todosResource);
store.set(todosResource, [{ id: "1", title: "First" }]);
store.update(todosResource, (current) => [...(current ?? []), { id: "2", title: "Second" }]);
// @ts-expect-error a typed key only accepts its own value type
store.set(todosResource, [{ name: "Ada" }]);
// @ts-expect-error the updater must return the resource type
store.update(usersResource, () => [{ id: "1", title: "x" }]);

// Plain string keys keep working, untyped.
store.set("counter", 1);
const counter = store.get<number>("counter");

// --- flows with typed targets -----------------------------------------------

const typedFlow = createFlow({
  action: createTodo,
  optimistic: {
    target: todosResource,
    // `current` is Todo[], not unknown
    apply: (current, input) => [{ id: `temp:${input.title}`, title: input.title, pending: true }, ...current],
  },
  reconcile: {
    target: todosResource,
    onSuccess: (current, result) =>
      current.map((todo) => (todo.pending && todo.title === result.title ? { ...todo, id: result.id, pending: false } : todo)),
  },
});
const typedFlowCheck: FlowDefinition<CreateTodoInput, { id: string; title: string }, Record<string, unknown>, Todo[]> = typedFlow;
// @ts-expect-error guards against the state silently becoming `any`
const typedFlowWrongState: FlowDefinition<CreateTodoInput, { id: string; title: string }, Record<string, unknown>, User[]> = typedFlow;

createFlow({
  action: createTodo,
  optimistic: {
    target: todosResource,
    // @ts-expect-error `current` is Todo[], so unknown members are rejected
    apply: (current) => current.notAField,
  },
});

createFlow({
  action: createTodo,
  // @ts-expect-error apply must return the resource type
  optimistic: { target: todosResource, apply: () => [{ name: "Ada" }] },
});

createFlow({
  action: createTodo,
  reconcile: {
    target: usersResource,
    // @ts-expect-error reconcile must return the type of its own target
    onSuccess: (current) => current.map((user) => ({ id: user.name })),
  },
});

// Helpers take the item type from a typed target.
const helperFlow = createFlow({
  action: createTodo,
  optimistic: optimistic.insert({
    target: todosResource,
    item: (input: CreateTodoInput) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
  }),
});

// Explicit helper type arguments must not erase the result type inferred from the action.
createFlow({
  action: createTodo,
  optimistic: optimistic.insert<CreateTodoInput, Todo>({
    target: todosResource,
    item: (input) => ({ id: `temp:${input.title}`, title: input.title }),
  }),
  reconcile: {
    target: todosResource,
    onSuccess: (current, result) => {
      const id: string = result.id;
      // @ts-expect-error result is { id; title }, not unknown or any
      void result.notAField;
      return current.map((todo) => ({ ...todo, id }));
    },
  },
});

optimistic.insert({
  target: todosResource,
  // @ts-expect-error item must produce a Todo for a Todo[] target
  item: (input: CreateTodoInput) => ({ name: input.title }),
});

optimistic.update({
  target: todosResource,
  match: (todo, input: { id: string }) => todo.id === input.id,
  update: (todo) => ({ ...todo, pending: false }),
});

// Untyped flows keep working.
const untypedFlow = createFlow({
  action: createTodo,
  optimistic: { target: "todos:list", apply: (current, _input) => current },
});
const noOptimisticFlow = createFlow({ action: createTodo });

void runFlow(typedFlow, { title: "a" }, { store });
void runFlow(helperFlow, { title: "a" }, { store });
void runFlow(untypedFlow, { title: "a" }, { store });
void runFlow(noOptimisticFlow, { title: "a" });

// --- React ------------------------------------------------------------------

function Components(serverTodos: Todo[], serverUsers: User[]) {
  const typed = useOptimisticFlow(typedFlow, serverTodos);
  const typedState: Todo[] = typed.state;

  // @ts-expect-error the state must match the flow's optimistic state type
  useOptimisticFlow(typedFlow, serverUsers);

  // Flows without a typed optimistic state take their type from `state`.
  const plain = useOptimisticFlow(noOptimisticFlow, serverUsers);
  const plainState: User[] = plain.state;

  const fromStore: Todo[] | undefined = useResource(todosResource, store);
  return { typedState, plainState, fromStore };
}

// --- testkit ----------------------------------------------------------------

const testStore = createTestStore();
const fromTestStore: Todo[] | undefined = testStore.getResource(todosResource);
expectResource(testStore, todosResource, [{ id: "1", title: "First" }]);
// @ts-expect-error expected value must match the resource type
expectResource(testStore, todosResource, [{ name: "Ada" }]);

export { maybeTodos, counter, typedFlowCheck, typedFlowWrongState, Components, fromTestStore };
