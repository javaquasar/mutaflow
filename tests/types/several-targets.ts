// `optimistic.also` and `queriesTarget`: what is typed, and what is not.
import { createFlow, defineResource, optimistic, runFlow } from "mutaflow";
import { queriesTarget, queryTarget } from "mutaflow/query";

type Todo = { id: string; title: string; done: boolean };
type Input = { id: string; done: boolean };

const action = async (input: Input) => ({ id: input.id, saved: true });

export const flow = createFlow({
  name: "setDone",
  action,
  optimistic: {
    target: queriesTarget<Todo[]>(["todos", "list"]),
    apply: (todos, input, target) => {
      const key: string | undefined = target;
      return key ? todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)) : todos;
    },
    also: (input) => [
      // The value is typed by the target.
      optimistic.patch(queryTarget<Todo>(["todos", "item", input.id]), (todo) => ({ ...todo, done: input.done })),
      optimistic.patch(defineResource<number>("open"), (open) => open - 1),
      // The list helpers fit too.
      optimistic.remove({ target: defineResource<Todo[]>("open-todos"), match: (todo, change: Input) => todo.id === change.id }),
      { target: "log", apply: (log: string[]) => [...log, input.id] },
    ],
  },
});

// The result type still comes from the action.
export async function save() {
  const run = await runFlow(flow, { id: "1", done: true });
  if (run.status === "success") {
    const saved: boolean = run.data.saved;
    return saved;
  }
  return undefined;
}

// @ts-expect-error the update must keep the type of the resource
optimistic.patch(queryTarget<Todo>(["todos", "item", "1"]), () => ({ title: 1 }));

createFlow({
  action,
  // @ts-expect-error the input has no `name`
  optimistic: { also: (input) => [optimistic.patch(defineResource<string>("name"), () => input.name)] },
});
