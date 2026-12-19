"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { subscribeToInvalidations } from "mutaflow/realtime";

import { events } from "../../lib/client-store";

// Refreshes the page when another user's mutation invalidated something:
// the todo list of every open page follows the others without a reload.
// This page's own mutations are skipped (`events`): their invalidations are
// applied already.
export function LiveRefresh() {
  const router = useRouter();
  const [received, setReceived] = useState(0);

  useEffect(
    () =>
      subscribeToInvalidations({
        url: "/api/invalidations",
        events,
        onInvalidate: () => {
          setReceived((count) => count + 1);
          router.refresh();
        },
        // Messages were missed for good: refresh everything.
        onReset: () => router.refresh(),
      }),
    [router],
  );

  return (
    <p data-testid="live-status" style={{ margin: 0, fontSize: 13, color: "#425466" }}>
      Live: {received === 0 ? "no changes from other users yet" : `${received} change${received === 1 ? "" : "s"} from other users`}
    </p>
  );
}
