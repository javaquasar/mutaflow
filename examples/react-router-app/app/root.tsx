import { MutaflowProvider } from "mutaflow/react";
import type { ReactNode } from "react";
import { Links, Meta, Outlet, Scripts, ScrollRestoration, useRevalidator } from "react-router";

import "./app.css";
import { events, outbox } from "./lib/flows";

export function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>mutaflow with React Router</title>
        <link rel="icon" href="data:," />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  // The flows post with fetch, which React Router does not see: `refresh`
  // loads the page's data again, and each optimistic update stays until it is here.
  const { revalidate } = useRevalidator();

  return (
    <MutaflowProvider events={events} outbox={outbox} refresh={revalidate} retries={1}>
      <Outlet />
    </MutaflowProvider>
  );
}
