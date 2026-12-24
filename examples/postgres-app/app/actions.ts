"use server";

import { revalidatePath, revalidateTag, updateTag } from "next/cache";
import { cookies } from "next/headers";

import { actionFailure } from "mutaflow";
import { createMutationAction } from "mutaflow/next/server";
import { createPostgresIdempotencyStore } from "mutaflow/postgres";

import { buy } from "../lib/buy.mutation";
import { pool } from "../lib/db";
import { hub } from "../lib/realtime";
import { runPurchase } from "../lib/shop";

export const buyAction = createMutationAction(
  buy,
  (input, call, { customer }) => runPurchase({ ...input, customer }, { mutationId: call?.mutationId, scope: customer }),
  { revalidatePath, revalidateTag, updateTag },
  {
    ctx: async () => {
      const customer = (await cookies()).get("customer")?.value;
      return customer ? { customer } : actionFailure({ code: "unauthorized", message: "Reload the page." });
    },
    idempotency: {
      store: createPostgresIdempotencyStore(pool),
      scope: (_input, { customer }) => customer,
      // Longer than a purchase takes. After a server died, its purchase can go on once this has passed.
      pendingTtlMs: 15_000,
    },
    broadcast: hub.publish,
  },
);
