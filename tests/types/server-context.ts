// Type-level tests: the server context resolved once per call by `ctx`.
import { actionFailure } from "mutaflow";
import { createMutationHandler } from "mutaflow/http";
import { defineMutation } from "mutaflow/next";
import { createMemoryIdempotencyStore, createMemoryRateLimiter, createMutationAction, withFlowContract } from "mutaflow/next/server";

type User = { id: string; admin: boolean };
declare function currentUser(): Promise<User | null>;

const rename = defineMutation<{ id: string; title: string }, { id: string }>({ name: "rename" });

// The type of ctx follows from what `ctx` returns, without its failure.
export const renameAction = createMutationAction(
  rename,
  async (input, _call, { user }) => {
    const id: string = user.id;
    return { id: `${input.id}:${id}` };
  },
  {},
  {
    ctx: async () => {
      const user = await currentUser();
      return user ? { user } : actionFailure({ code: "unauthorized" });
    },
    authorize: (input, _call, { user }) => user.admin || input.id.startsWith(user.id),
    rateLimit: { limiter: createMemoryRateLimiter(), limit: 5, windowMs: 1000, key: (_input, _call, ctx) => ctx.user.id },
    idempotency: { store: createMemoryIdempotencyStore(), scope: (_input, ctx) => ctx.user.id },
    precondition: { current: (_input, ctx) => ({ version: ctx.user.id }) },
  },
);

createMutationAction(
  rename,
  // @ts-expect-error ctx has no `tenant`
  async (_input, _call, ctx) => ({ id: ctx.tenant }),
  {},
  { ctx: async () => ({ user: { id: "u", admin: false } }) },
);

// Without `ctx`, the third argument is undefined.
createMutationAction(
  rename,
  async (input, _call, ctx) => {
    const none: undefined = ctx;
    return { id: input.id, none };
  },
  {},
);

withFlowContract({}, async (input: { id: string }, _call, ctx) => `${input.id}:${ctx.org}`, {}, { ctx: () => ({ org: "acme" }) });

export const renameHandler = createMutationHandler(rename, async (input, _context, ctx) => ({ id: `${input.id}:${ctx.userId}` }), {
  ctx: (request: Request) => ({ userId: request.headers.get("x-user") ?? "anonymous" }),
});

// audit.actor gets the typed ctx.
createMutationAction(
  rename,
  async (input) => ({ id: input.id }),
  {},
  {
    ctx: async () => ({ user: (await currentUser())! }),
    audit: { write: () => {}, actor: ({ user }) => user.id },
  },
);
createMutationAction(
  rename,
  async (input) => ({ id: input.id }),
  {},
  {
    ctx: async () => ({ user: (await currentUser())! }),
    // @ts-expect-error the ctx has no `account`
    audit: { write: () => {}, actor: ({ account }) => account },
  },
);

// handleError gets the typed input and ctx, and may answer with a failure.
createMutationAction(
  rename,
  async (input) => ({ id: input.id }),
  {},
  {
    ctx: async () => ({ user: (await currentUser())! }),
    handleError: (_error, { input, ctx, action }) => {
      const title: string = input.title;
      const user: string | undefined = ctx?.user.id;
      return actionFailure({ code: "internal", message: `${action} ${title} ${user ?? ""}` });
    },
  },
);

// Next.js's after() fits the after option.
declare function nextAfter<T>(task: Promise<T> | (() => T | Promise<T>)): void;
createMutationAction(rename, async (input) => ({ id: input.id }), {}, { after: nextAfter });
