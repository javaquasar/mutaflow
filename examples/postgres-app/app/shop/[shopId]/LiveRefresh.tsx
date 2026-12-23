"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { pollingSource, subscribeToInvalidations } from "mutaflow/realtime";

import { events } from "../../../lib/flows";

// Other customers' purchases, made on any server, refresh this page.
export function LiveRefresh({ since, poll }: { since: string; poll: boolean }) {
  const router = useRouter();
  // A refresh renders a new position; the open connection does not need it.
  const [from] = useState(since);

  useEffect(
    () =>
      subscribeToInvalidations({
        ...(poll ? { source: pollingSource("/api/poll", { intervalMs: 1000 }) } : { url: "/api/live" }),
        since: from,
        events, // This browser's own purchases are on the page already.
        onInvalidate: () => router.refresh(),
        onReset: () => router.refresh(),
      }),
    [router, from, poll],
  );

  return null;
}
