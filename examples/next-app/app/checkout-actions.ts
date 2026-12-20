"use server";

import { updateTag } from "next/cache";

import { isActionFailure } from "mutaflow";

import { action } from "../lib/action-client";
import { runCheckout } from "../lib/checkout";
import { checkoutInvalidation, placeOrder } from "../lib/checkout.mutation";
import { currentUser } from "../lib/session";

// The checkout saga behind a server action. The saga keeps its progress under
// the call's mutation id, scoped to the user like the idempotency key: the id
// comes from the client, and another user's id must not return their order.
export const placeOrderAction = action.mutation(placeOrder, async (input, call, { user }) => {
  const result = await runCheckout(input, { mutationId: call?.mutationId, scope: user.id });

  // A failed saga changed data too: its undone steps put the mug back and
  // refunded the charge. The contract only revalidates after a success, so
  // the shop's tag is updated here.
  if (isActionFailure(result)) {
    updateTag(checkoutInvalidation.tags.checkouts.byId(input.checkoutId).value);
  }

  return result;
});

// Each step's state for the last run, for the steps list on the page.
export async function checkoutStatusAction(mutationId: string) {
  const user = await currentUser();
  return user ? runCheckout.status(mutationId, { scope: user.id }) : null;
}
