import { unstable_cache } from "next/cache";

import { orderInvalidation } from "./payments.mutation";

// A demo order book and a fake card processor, in memory like lib/data.ts.
// The processor charges every call it gets: keeping one click from charging
// twice is the app's job, which is what the payment example shows.

export type Order = {
  id: string;
  total: number;
  status: "unpaid" | "paid";
  chargeId?: string;
};

export type Charge = {
  id: string;
  orderId: string;
  amount: number;
};

const globalStore = globalThis as typeof globalThis & {
  __mutaflowExampleOrders?: Map<string, Order>;
  __mutaflowExampleCharges?: Charge[];
};

const orders = (globalStore.__mutaflowExampleOrders ??= new Map());
const charges = (globalStore.__mutaflowExampleCharges ??= []);

export const DEMO_ORDER_TOTAL = 42;

/** Any order id opens a fresh demo order, so each visitor (and e2e test) gets its own. */
export function ensureDemoOrder(orderId: string): Order {
  let order = orders.get(orderId);

  if (!order) {
    order = { id: orderId, total: DEMO_ORDER_TOTAL, status: "unpaid" };
    orders.set(orderId, order);
  }

  return order;
}

export function getOrder(orderId: string) {
  return unstable_cache(
    async () => {
      const order = ensureDemoOrder(orderId);
      return { ...order, charges: charges.filter((charge) => charge.orderId === orderId).length };
    },
    ["orders.byId", orderId],
    { tags: [orderInvalidation.tags.orders.byId(orderId).value] },
  )();
}

/** The card processor: slow, and it charges every time it is called. */
export async function chargeCard(orderId: string, amount: number): Promise<Charge> {
  await new Promise((resolve) => setTimeout(resolve, 600));
  const charge = { id: `ch_${charges.length + 1}_${Date.now().toString(36)}`, orderId, amount };
  charges.push(charge);
  return charge;
}

export function markPaid(orderId: string, chargeId: string) {
  const order = ensureDemoOrder(orderId);
  order.status = "paid";
  order.chargeId = chargeId;
}
