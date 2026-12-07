"use server";

import { revalidatePath, revalidateTag, updateTag } from "next/cache";

import { actionFailure } from "mutaflow";
import { createMutationAction } from "mutaflow/next/server";

import { idempotencyStore } from "../lib/idempotency";
import { chargeCard, ensureDemoOrder, markPaid } from "../lib/payments";
import { payOrder } from "../lib/payments.mutation";

// Three layers keep one click from charging twice:
//
// 1. The client flow drops clicks while a payment for the order is in flight
//    (concurrency "drop", see lib/payment-flows.ts): a double click sends one
//    request.
// 2. Idempotency: the flow retries a request whose response was lost, with the
//    same mutation id. The server answers the retry with the stored result
//    instead of charging again, even when the retry reaches another server
//    instance (with REDIS_URL set) or arrives while the first call still runs.
// 3. The order itself: a second payment with a new mutation id (another tab,
//    a reload) finds the order paid and is refused.
export const payOrderAction = createMutationAction(
  payOrder,
  async ({ orderId }) => {
    const order = ensureDemoOrder(orderId);

    if (order.status === "paid") {
      return actionFailure({ code: "already_paid", formErrors: ["This order is already paid"] });
    }

    const charge = await chargeCard(order.id, order.total);
    markPaid(order.id, charge.id);

    return { orderId: order.id, chargeId: charge.id };
  },
  { revalidateTag, updateTag, revalidatePath },
  {
    idempotency: {
      store: idempotencyStore,
      // In a real app, scope keys to the signed-in user:
      // scope: async () => (await auth()).userId,
      scope: (input) => input.orderId,
      // The card processor can be slow: a retry waits for the first call.
      waitMs: 15_000,
    },
  },
);
