"use client";

import { MutaflowProvider } from "mutaflow/react";

import { events } from "../../lib/client-store";

// Every mutaflow hook of the app reports to `events`. A file of its own,
// because the root layout is a Server Component and cannot pass the store.
export function Providers({ children }: { children: React.ReactNode }) {
  return <MutaflowProvider events={events}>{children}</MutaflowProvider>;
}
