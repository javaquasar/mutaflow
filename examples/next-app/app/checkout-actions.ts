"use server";

import { action } from "../lib/action-client";
import { runCheckout } from "../lib/checkout";
import { placeOrder } from "../lib/checkout.mutation";
import { currentUser } from "../lib/session";

// The checkout saga behind a server action. The saga keeps its progress under
// the call's mutation id, scoped to the user like the idempotency key: the id
// comes from the client, and another user's id must not return their order.
// When the saga fails, the mutation's `invalidateOnFailure` updates the shop.
export const placeOrderAction = action.mutation(placeOrder, async (input, call, { user }) =>
  runCheckout(input, { mutationId: call?.mutationId, scope: user.id }),
);

// Each step's state for the last run, for the steps list on the page.
export async function checkoutStatusAction(mutationId: string) {
  const user = await currentUser();
  return user ? runCheckout.status(mutationId, { scope: user.id }) : null;
}
