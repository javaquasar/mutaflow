import { handleCreateTodo } from "../lib/create-todo.server";
import type { Route } from "./+types/api.todos.create";

export const action = (args: Route.ActionArgs) => handleCreateTodo(args);
