import Link from "next/link";
import { Suspense } from "react";

import { getOrder } from "../../../lib/payments";
import { PayButton } from "./PayButton";

type PayPageProps = { params: Promise<{ orderId: string }> };

export default function PayPage({ params }: PayPageProps) {
  return (
    <main style={{ maxWidth: 560, margin: "0 auto", padding: 32, display: "grid", gap: 16 }}>
      <Link href="/">← Todos</Link>
      {/* The order is read on every request: the rest of the page is prerendered. */}
      <Suspense fallback={<p>Loading the order…</p>}>
        <Order params={params} />
      </Suspense>
    </main>
  );
}

async function Order({ params }: PayPageProps) {
  const { orderId } = await params;
  const order = await getOrder(orderId);

  return (
    <>
      <h1 style={{ margin: 0 }}>Order {order.id}</h1>
      <p style={{ margin: 0, color: "#425466" }}>
        A payment that must not happen twice: double clicks, a lost response and a second tab all end in one charge.
      </p>
      <dl style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "4px 16px", margin: 0 }}>
        <dt>Total</dt>
        <dd style={{ margin: 0 }}>${order.total.toFixed(2)}</dd>
        <dt>Status</dt>
        <dd style={{ margin: 0 }} data-testid="order-status">
          {order.status}
        </dd>
        <dt>Card charges</dt>
        <dd style={{ margin: 0 }} data-testid="charge-count">
          {order.charges}
        </dd>
      </dl>
      <PayButton orderId={order.id} total={order.total} paid={order.status === "paid"} />
    </>
  );
}
