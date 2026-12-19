import { NextResponse, type NextRequest } from "next/server";

import { DEMO_USER_COOKIE } from "./lib/session";

// The demo has no sign-in: each browser gets its own user id in a cookie on
// its first request, before any server action runs. Server actions read it
// through the action client's ctx (lib/action-client.ts).
export function proxy(request: NextRequest) {
  if (request.cookies.has(DEMO_USER_COOKIE)) {
    return NextResponse.next();
  }

  const id = `user-${crypto.randomUUID().slice(0, 8)}`;
  // This request already sees it, so the first render has a user too.
  request.cookies.set(DEMO_USER_COOKIE, id);
  const response = NextResponse.next({ request });
  response.cookies.set(DEMO_USER_COOKIE, id, { httpOnly: true, sameSite: "lax", path: "/" });
  return response;
}

export const config = { matcher: ["/((?!_next/|favicon).*)"] };
