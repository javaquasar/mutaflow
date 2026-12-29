import { createRootRoute, HeadContent, Outlet, Scripts, useRouter } from "@tanstack/react-router";
import { MutaflowProvider } from "mutaflow/react";
import { useCallback } from "react";

import appCss from "../app.css?url";
import { events, outbox } from "../lib/flows";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "mutaflow with TanStack Start" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", href: "data:," },
    ],
  }),
  component: Root,
});

function Root() {
  const router = useRouter();
  // The flows post with fetch, which the router does not see: `refresh` loads
  // the page's data again, and each optimistic update stays until it is here.
  // `sync` matters: without it, `invalidate` resolves before the loaders have run.
  const refresh = useCallback(() => router.invalidate({ sync: true }), [router]);

  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        <MutaflowProvider events={events} outbox={outbox} refresh={refresh} retries={1}>
          <Outlet />
        </MutaflowProvider>
        <Scripts />
      </body>
    </html>
  );
}
