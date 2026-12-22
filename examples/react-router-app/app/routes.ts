import { index, route, type RouteConfig } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("api/todos/create", "routes/api.todos.create.ts"),
  route("api/todos/toggle", "routes/api.todos.toggle.ts"),
  route("api/todos/rename", "routes/api.todos.rename.ts"),
] satisfies RouteConfig;
