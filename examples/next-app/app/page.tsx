import Link from "next/link";

import { DevtoolsPanel } from "./_components/DevtoolsPanel";
import { LiveRefresh } from "./_components/LiveRefresh";
import { TodoExperience } from "./_components/TodoExperience";
import { listTodos } from "../lib/data";

export default async function Page() {
  const todos = await listTodos();

  return (
    <main style={{ maxWidth: 1120, margin: "0 auto", padding: 32, display: "grid", gap: 24 }}>
      <section
        style={{
          display: "grid",
          gap: 12,
          padding: 24,
          borderRadius: 24,
          background: "rgba(255,255,255,0.86)",
          border: "1px solid rgba(16, 32, 51, 0.08)",
          boxShadow: "0 24px 60px rgba(18, 43, 70, 0.08)",
        }}
      >
        <span style={{ fontSize: 12, letterSpacing: 1.4, textTransform: "uppercase", color: "#145da0" }}>Next App Router Example</span>
        <h1 style={{ margin: 0, fontSize: 40 }}>Mutaflow with real server actions and a devtools panel</h1>
        <p style={{ margin: 0, color: "#425466", maxWidth: 760 }}>
          This example shows a real App Router page using a server action, optimistic updates through React <code>useOptimistic</code>,
          event-driven flow tracking, and a prototype timeline inspector from <code>@mutaflow/devtools</code>.
        </p>
        <p style={{ margin: 0 }}>
          <Link href="/pay/demo-order">Payment example</Link>: one charge per order, whatever the clicks and the network do.
        </p>
        <p style={{ margin: 0 }}>
          <Link href="/notes/demo-note">Note editor</Link>: edits that survive going offline, show in every tab, and ask what to keep on a
          conflict.
        </p>
        <p style={{ margin: 0 }}>
          <Link href="/checkout/demo">Checkout</Link>: a saga that reserves, charges and confirms, and undoes the steps done when one fails.
        </p>
        <LiveRefresh />
      </section>

      <section style={{ display: "grid", gridTemplateColumns: "1.1fr 0.9fr", gap: 24, alignItems: "start" }}>
        <TodoExperience todos={todos} />
        <DevtoolsPanel />
      </section>
    </main>
  );
}
