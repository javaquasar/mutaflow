import { unstable_cache } from "next/cache";

export type TodoRecord = {
  id: string;
  title: string;
  done: boolean;
  createdAt: string;
};

// Kept on globalThis so the page and the server action share one in-memory
// list: Next.js may load this module separately for each of them.
const globalStore = globalThis as typeof globalThis & { __mutaflowExampleTodos?: TodoRecord[] };

const todos: TodoRecord[] = globalStore.__mutaflowExampleTodos ??= [
  {
    id: "todo-initial",
    title: "Read Mutaflow source",
    done: false,
    createdAt: new Date("2026-03-25T09:00:00.000Z").toISOString(),
  },
];

// Tagged with the same tag the create-todo contract invalidates, so the page
// shows the new todo as soon as the server action finishes.
export const listTodos = unstable_cache(
  async (): Promise<TodoRecord[]> => [...todos],
  ["todos.list"],
  { tags: ["todos.list"] },
);

export async function insertTodo(title: string): Promise<TodoRecord> {
  const todo = {
    id: `todo-${Date.now()}`,
    title,
    done: false,
    createdAt: new Date().toISOString(),
  } satisfies TodoRecord;

  todos.unshift(todo);
  return todo;
}

export async function titleExists(title: string): Promise<boolean> {
  const normalized = title.trim().toLowerCase();
  return todos.some((todo) => todo.title.trim().toLowerCase() === normalized);
}

// Slow on purpose, so quick clicks pile up behind the first call.
export async function setTodoDone(id: string, done: boolean): Promise<TodoRecord | null> {
  await new Promise((resolve) => setTimeout(resolve, 400));

  const todo = todos.find((item) => item.id === id);

  if (!todo) {
    return null;
  }

  todo.done = done;
  return todo;
}

export async function deleteTodo(id: string): Promise<boolean> {
  const index = todos.findIndex((item) => item.id === id);

  if (index === -1) {
    return false;
  }

  todos.splice(index, 1);
  return true;
}
