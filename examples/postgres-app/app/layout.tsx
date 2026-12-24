import "./globals.css";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Mutaflow Postgres Example",
  description: "A shop on several servers and one Postgres: sagas, idempotency and realtime.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
