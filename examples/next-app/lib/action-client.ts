// What every server action of the app shares, set once: the cache bindings,
// who is calling, the audit log and what to do with an unexpected error.
// Imported by the "use server" modules in app/; not one itself, because it
// exports an object, not actions.
import { revalidatePath, revalidateTag, updateTag } from "next/cache";
import { after } from "next/server";

import { actionFailure } from "mutaflow";
import { createActionClient, createMemoryRateLimiter, type RateLimiter } from "mutaflow/next/server";

import { recordAudit } from "./audit";
import { idempotencyStore } from "./idempotency";
import { hub } from "./realtime";
import { currentUser } from "./session";

export const action = createActionClient({
  cache: { revalidateTag, updateTag, revalidatePath },
  // Resolved once per call and passed, typed, to the handler and the guards.
  // Without a user the call ends here with code "unauthorized".
  ctx: async () => {
    const user = await currentUser();
    return user ? { user } : actionFailure({ code: "unauthorized", message: "Reload the page to get a demo session." });
  },
  // Every action is idempotent: a retry with the same mutation id gets the
  // stored result. Ids are the user's own: another user's call never gets it.
  idempotency: { store: idempotencyStore, scope: (_input, { user }) => user.id },
  // One entry per call, with the user; see /api/audit.
  audit: { write: recordAudit, actor: ({ user }) => user.id },
  // What each successful mutation invalidated goes to the other open pages
  // (LiveRefresh); not for failures, and not again for a replayed retry.
  broadcast: hub.publish,
  // The audit write and the broadcast run after the response is sent: the
  // user does not wait for them.
  after,
  // A bug or an outage, not an expected failure: log it, and answer with a
  // message the form can show. Next.js would hide the error's own message.
  handleError: (error, { action: name, mutationId, ctx }) => {
    console.error("[example] unexpected error", { action: name, mutationId, user: ctx?.user.id, error });
    return actionFailure({ code: "internal", message: "Something went wrong on our side. Try again." });
  },
});

// One limiter per server process. With several instances, use
// createRedisRateLimiter from mutaflow/redis instead.
const globalLimiter = globalThis as typeof globalThis & { __exampleRateLimiter?: RateLimiter };
export const rateLimiter = (globalLimiter.__exampleRateLimiter ??= createMemoryRateLimiter());
