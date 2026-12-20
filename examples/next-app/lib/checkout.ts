import { Redis } from "ioredis";
import { unstable_cache } from "next/cache";

import { actionFailure } from "mutaflow";
import { createRedisSagaStore } from "mutaflow/redis";
import { createMemorySagaStore, createSagaRunner, defineSaga, type SagaStore } from "mutaflow/saga";

import { checkoutInvalidation, type PlaceOrderInput, type PlacedOrder } from "./checkout.mutation";

// A demo shop, in memory like lib/data.ts: each checkout id has its own
// stock, card charges, refunds and order, so each visitor (and e2e test)
// starts fresh. The checkout is a saga of three steps (reserve the item,
// charge the card, confirm the order); when a step fails, the steps done
// before it are undone: the item goes back on the shelf, the charge is refunded.

export const STOCK = 2;
export const PRICE = 25;

type Shop = {
  stock: number;
  charges: string[];
  refunds: string[];
  orders: string[];
};

const globalShops = globalThis as typeof globalThis & {
  __mutaflowExampleShops?: Map<string, Shop>;
  __mutaflowSagaStore?: SagaStore;
};
const shops = (globalShops.__mutaflowExampleShops ??= new Map());

function shopOf(checkoutId: string): Shop {
  let shop = shops.get(checkoutId);
  if (!shop) {
    shop = { stock: STOCK, charges: [], refunds: [], orders: [] };
    shops.set(checkoutId, shop);
  }
  return shop;
}

export function getShop(checkoutId: string) {
  return unstable_cache(async () => ({ ...shopOf(checkoutId) }), ["checkouts.byId", checkoutId], {
    tags: [checkoutInvalidation.tags.checkouts.byId(checkoutId).value],
  })();
}

const checkout = defineSaga<PlaceOrderInput, PlacedOrder, "out_of_stock" | "card_declined">({
  name: "checkout",
  steps: [
    {
      name: "reserve",
      run: async ({ input }) => {
        const shop = shopOf(input.checkoutId);
        if (shop.stock === 0) {
          return actionFailure({ code: "out_of_stock", formErrors: ["Sold out"] });
        }
        shop.stock -= 1;
        return { item: "mug" };
      },
      compensate: async ({ input }) => {
        shopOf(input.checkoutId).stock += 1;
      },
    },
    {
      name: "charge",
      run: async ({ input }) => {
        if (input.scenario === "decline") {
          return actionFailure({ code: "card_declined", formErrors: ["The card was declined"] });
        }
        // The card processor is slow, and charges every call it gets.
        await new Promise((resolve) => setTimeout(resolve, 400));
        const shop = shopOf(input.checkoutId);
        const chargeId = `ch_${input.checkoutId}_${shop.charges.length + 1}`;
        shop.charges.push(chargeId);
        return { chargeId };
      },
      // Safe to run twice: a refund is recorded once per charge.
      compensate: async ({ input, result }) => {
        const { chargeId } = result as { chargeId: string };
        const shop = shopOf(input.checkoutId);
        if (!shop.refunds.includes(chargeId)) shop.refunds.push(chargeId);
      },
    },
    {
      name: "confirm",
      run: async ({ input, results }) => {
        if (input.scenario === "confirm-fails") {
          throw new Error("The order service is down");
        }
        const shop = shopOf(input.checkoutId);
        const orderId = `order_${input.checkoutId}_${shop.orders.length + 1}`;
        shop.orders.push(orderId);
        return { orderId, chargeId: (results.charge as { chargeId: string }).chargeId };
      },
    },
  ],
});

// With REDIS_URL, progress is kept in Redis, so a retry on another server
// instance goes on from the step the first call stopped at.
function createStore(): SagaStore {
  const url = process.env.REDIS_URL;
  return url ? createRedisSagaStore(new Redis(url, { maxRetriesPerRequest: 2 }), { prefix: "example:" }) : createMemorySagaStore();
}

export const runCheckout = createSagaRunner(checkout, {
  store: (globalShops.__mutaflowSagaStore ??= createStore()),
  onStep: ({ step, phase, mutationId }) => console.log(`[example] checkout ${step} ${phase}`, { mutationId }),
});
