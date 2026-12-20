import Link from "next/link";
import { Suspense } from "react";

import { PRICE, getShop } from "../../../lib/checkout";
import { CheckoutForm } from "./CheckoutForm";

type CheckoutPageProps = { params: Promise<{ checkoutId: string }> };

export default function CheckoutPage({ params }: CheckoutPageProps) {
  return (
    <main style={{ maxWidth: 560, margin: "0 auto", padding: 32, display: "grid", gap: 16 }}>
      <Link href="/">← Todos</Link>
      <h1 style={{ margin: 0 }}>Checkout</h1>
      <p style={{ margin: 0, color: "#425466" }}>
        A saga of three steps: reserve the mug, charge the card, confirm the order. When a step fails, the steps before it are undone. Pick
        what should go wrong.
      </p>
      {/* The shop is read on every request: the rest of the page is prerendered. */}
      <Suspense fallback={<p>Loading the shop…</p>}>
        <Shop params={params} />
      </Suspense>
    </main>
  );
}

async function Shop({ params }: CheckoutPageProps) {
  const { checkoutId } = await params;
  const shop = await getShop(checkoutId);

  return (
    <>
      <dl style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "4px 16px", margin: 0 }}>
        <dt>Mugs in stock</dt>
        <dd style={{ margin: 0 }} data-testid="stock">
          {shop.stock}
        </dd>
        <dt>Card charges</dt>
        <dd style={{ margin: 0 }} data-testid="charges">
          {shop.charges.length}
        </dd>
        <dt>Refunds</dt>
        <dd style={{ margin: 0 }} data-testid="refunds">
          {shop.refunds.length}
        </dd>
        <dt>Orders</dt>
        <dd style={{ margin: 0 }} data-testid="orders">
          {shop.orders.length}
        </dd>
      </dl>
      <CheckoutForm checkoutId={checkoutId} price={PRICE} />
    </>
  );
}
