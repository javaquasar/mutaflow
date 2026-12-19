// Type-level tests: an action client shares the context and options of an app's actions.
import { actionFailure } from "mutaflow";
import { defineMutation } from "mutaflow/next";
import { createActionClient } from "mutaflow/next/server";

type User = { id: string; admin: boolean };
declare function currentUser(): Promise<User | null>;

const deleteTodo = defineMutation<{ id: string }, { id: string }, "not_found">({ name: "deleteTodo" });

const action = createActionClient({ cache: {} });

// Without ctx, the handler's ctx is undefined.
action.mutation(deleteTodo, async (input, _call, ctx) => {
  const none: undefined = ctx;
  return { id: `${input.id}${none ?? ""}` };
});

const userAction = action.extend({
  ctx: async () => {
    const user = await currentUser();
    return user ? { user } : actionFailure({ code: "unauthorized" });
  },
  rateLimit: {
    limiter: { hit: () => ({ allowed: true, remaining: 1, retryAfterMs: 0 }) },
    limit: 1,
    windowMs: 1,
    key: (_input, _call, { user }) => user.id,
  },
});

// The handler and the action's checks get the client's ctx, typed.
export const deleteTodoAction = userAction.mutation(
  deleteTodo,
  async (input, _call, { user }) => (user.admin ? { id: input.id } : actionFailure({ code: "not_found" })),
  { authorize: (input, _call, { user }) => input.id.startsWith(user.id) },
);

// The codes declared with the mutation still hold.
// @ts-expect-error "typo" is not a code of deleteTodo
userAction.mutation(deleteTodo, async () => actionFailure({ code: "typo" }));

// extend keeps what the context had.
const adminAction = userAction.extend({
  ctx: (ctx) => (ctx.user.admin ? { ...ctx, admin: true as const } : actionFailure({ code: "forbidden" })),
});
adminAction.mutation(deleteTodo, async (input, _call, { user, admin }) => {
  const yes: true = admin;
  return { id: `${input.id}:${user.id}:${yes}` };
});

// @ts-expect-error the next context must keep `user`
userAction.extend({ ctx: () => ({ team: "a" }) });

// An action does not resolve its own ctx: the client does.
// @ts-expect-error no ctx per action
userAction.mutation(deleteTodo, async (input) => ({ id: input.id }), { ctx: () => ({}) });

// Nested options may be partial on the client and on an action; they are merged.
declare const limiter: import("mutaflow/next/server").RateLimiter;
const limited = createActionClient({
  ctx: async () => ({ user: (await currentUser())! }),
  rateLimit: { limiter, key: (_input, _call, { user }) => user.id },
});
limited.mutation(deleteTodo, async (input) => ({ id: input.id }), { rateLimit: { limit: 5, windowMs: 10_000 } });
// @ts-expect-error not a field of the rate limit
limited.mutation(deleteTodo, async (input) => ({ id: input.id }), { rateLimit: { max: 5 } });
