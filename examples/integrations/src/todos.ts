// The todos API the integration examples share: a server action or a fetch
// in a real app.
export type Todo = { id: string; title: string; done: boolean };

export async function fetchTodos(): Promise<Todo[]> {
  const response = await fetch("/api/todos");
  return response.json() as Promise<Todo[]>;
}

export async function toggleTodoAction(input: { id: string; done: boolean }): Promise<Todo> {
  const response = await fetch(`/api/todos/${input.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ done: input.done }),
  });
  return response.json() as Promise<Todo>;
}

export const toggle = (todos: Todo[], input: { id: string; done: boolean }) =>
  todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo));
