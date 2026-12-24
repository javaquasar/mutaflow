import { notFound } from "next/navigation";
import { connection } from "next/server";

import { hub } from "../../../lib/realtime";
import { getShop, PRICE } from "../../../lib/shop";
import { LiveRefresh } from "./LiveRefresh";
import { ShopView } from "./ShopView";

type Props = { params: Promise<{ shopId: string }>; searchParams: Promise<{ live?: string }> };

export default async function ShopPage({ params, searchParams }: Props) {
  await connection();
  const { shopId } = await params;
  if (!/^[\w-]{1,60}$/.test(shopId)) notFound();
  // Before the shop is read: the browser asks for the changes made after this.
  const since = await hub.position();

  return (
    <main className="shop">
      <h1>Mugs</h1>
      <ShopView shopId={shopId} shop={await getShop(shopId)} price={PRICE} />
      <LiveRefresh since={since} poll={(await searchParams).live === "poll"} />
    </main>
  );
}
