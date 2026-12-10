// Type-level tests: the HTTP transport for React Router 7 and TanStack Start.
import { conflictFailure, createFlow, getConflict } from "mutaflow";
import { createHttpAction, createMutationHandler } from "mutaflow/http";
import { defineMutation } from "mutaflow/next";
import { createMemoryIdempotencyStore } from "mutaflow/next/server";

type RenameInput = { id: string; title: string; version: number };
type Todo = { id: string; title: string; version: number };

const renameTodo = defineMutation<RenameInput, Todo>({
  name: "renameTodo",
  version: { read: (input) => input.version, write: (input, version) => ({ ...input, version: Number(version) }) },
});

const handle = createMutationHandler(
  renameTodo,
  async (input) => {
    const title: string = input.title;
    return title ? { ...input } : conflictFailure({ expectedVersion: input.version, currentVersion: null });
  },
  {
    idempotency: { store: createMemoryIdempotencyStore() },
    precondition: { current: (input) => ({ version: input.version }) },
    onError: (error, request) => void [error, request.url],
  },
);

// React Router 7: `action` gets { request, params, context } and may return a Response.
type ActionFunctionArgs = { request: Request; params: Record<string, string | undefined>; context: unknown };
export const action = (args: ActionFunctionArgs): Promise<Response> => handle(args);

// TanStack Start: a server route handler gets { request }; a bare Request works too.
export const POST = ({ request }: { request: Request }) => handle(request);

// The client half plugs into the mutation and into a plain flow.
export const renameTodoFlow = renameTodo.client(createHttpAction<RenameInput, Todo>("/api/todos/rename"));
export const plainFlow = createFlow({ name: "rename", action: createHttpAction<RenameInput, Todo>(new URL("https://app.test/x")) });
export const conflictOf = (error: unknown) => getConflict<Todo>(error)?.current?.title;

// @ts-expect-error the handler gets the mutation's input type
createMutationHandler(renameTodo, async (input) => input.missing);

// @ts-expect-error the handler takes a Request, not a URL
handle("https://app.test/x");
