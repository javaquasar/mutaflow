import "./globals.css";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Mutaflow Next.js Example",
  description: "A todo list with optimistic updates, rollback and devtools.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
