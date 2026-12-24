import { actionFailure } from "mutaflow";
import { createPostgresSagaStore } from "mutaflow/postgres";
import { createSagaRunner, defineSaga } from "mutaflow/saga";

import type { BuyInput, Purchase } from "./buy.mutation";
import { pool, transaction } from "./db";

export const STOCK = 3;
export const PRICE = 25;

export type Shop = { stock: number; orders: string[] };

/** Read from the database on every request: each server has its own Next.js cache, and there are several. */
export async function getShop(shopId: string): Promise<Shop> {
  await pool.query("INSERT INTO shops (id, stock) VALUES ($1, $2) ON CONFLICT DO NOTHING", [shopId, STOCK]);
  const [shop, orders] = await Promise.all([
    pool.query<{ stock: number }>("SELECT stock FROM shops WHERE id = $1", [shopId]),
    pool.query<{ number: string }>("SELECT number FROM orders WHERE shop = $1 ORDER BY number", [shopId]),
  ]);
  return { stock: shop.rows[0]!.stock, orders: orders.rows.map((row) => `#${row.number}`) };
}

type Context = { input: BuyInput & { customer: string }; mutationId?: string };

// Every step and every undo writes under the purchase's id, and does nothing
// the second time. The saga saves its progress after a step, so a server that
// dies between the step and the save makes the next call run that step again.
const idOf = ({ input, mutationId }: Context) => {
  if (!mutationId) throw new Error("A purchase needs a mutation id.");
  return `${input.customer}:${mutationId}`;
};

const purchase = defineSaga<Context["input"], Purchase, "out_of_stock" | "card_declined">({
  name: "purchase",
  steps: [
    {
      name: "reserve",
      // Returns nothing when it worked.
      run: (context) =>
        transaction(async (client) => {
          const { shopId } = context.input;
          const added = await client.query("INSERT INTO reservations (purchase, shop) VALUES ($1, $2) ON CONFLICT DO NOTHING", [
            idOf(context),
            shopId,
          ]);
          if (added.rowCount === 0) return undefined;
          const taken = await client.query("UPDATE shops SET stock = stock - 1 WHERE id = $1 AND stock > 0", [shopId]);
          if (taken.rowCount === 0) {
            await client.query("DELETE FROM reservations WHERE purchase = $1", [idOf(context)]);
            return actionFailure({ code: "out_of_stock", formErrors: ["Sold out"] });
          }
          return undefined;
        }),
      compensate: (context) =>
        transaction(async (client) => {
          const released = await client.query("UPDATE reservations SET released = true WHERE purchase = $1 AND NOT released", [
            idOf(context),
          ]);
          if (released.rowCount) await client.query("UPDATE shops SET stock = stock + 1 WHERE id = $1", [context.input.shopId]);
        }),
    },
    {
      name: "charge",
      run: async (context) => {
        const { shopId, scenario } = context.input;
        if (scenario === "card-declined") {
          return actionFailure({ code: "card_declined", formErrors: ["The card was declined"] });
        }
        // The payment provider gets the purchase id as its idempotency key.
        await pool.query("INSERT INTO charges (purchase, shop, amount) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [
          idOf(context),
          shopId,
          PRICE,
        ]);
        await new Promise((resolve) => setTimeout(resolve, 300));
        if (scenario === "server-dies-after-charge" && process.env.SHOP_FAULTS === "1") {
          // Once per purchase: the call that comes after goes through.
          const first = await pool.query("INSERT INTO crashes (purchase) VALUES ($1) ON CONFLICT DO NOTHING", [idOf(context)]);
          if (first.rowCount) process.kill(process.pid, "SIGKILL");
        }
        return undefined;
      },
      compensate: async (context) => {
        await pool.query("UPDATE charges SET refunded = true WHERE purchase = $1", [idOf(context)]);
      },
    },
    {
      name: "order",
      run: async (context) => {
        const { shopId, scenario, customer } = context.input;
        if (scenario === "order-service-down") throw new Error("The order service is down");
        await pool.query("INSERT INTO orders (purchase, shop, customer) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [
          idOf(context),
          shopId,
          customer,
        ]);
        const placed = await pool.query<{ number: string }>("SELECT number FROM orders WHERE purchase = $1", [idOf(context)]);
        return { orderId: `#${placed.rows[0]!.number}` };
      },
    },
  ],
});

export const runPurchase = createSagaRunner(purchase, {
  store: createPostgresSagaStore(pool),
  onStep: ({ step, phase, mutationId }) => console.log(`[shop] ${step} ${phase} ${mutationId}`),
});
