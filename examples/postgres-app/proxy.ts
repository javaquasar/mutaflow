import { NextResponse, type NextRequest } from "next/server";

// A demo sign-in: every new browser becomes a new customer.
export function proxy(request: NextRequest) {
  if (request.cookies.has("customer")) return NextResponse.next();

  const customer = crypto.randomUUID();
  const headers = new Headers(request.headers);
  headers.append("cookie", `customer=${customer}`);
  const response = NextResponse.next({ request: { headers } });
  response.cookies.set("customer", customer, { httpOnly: true, sameSite: "lax", path: "/" });
  return response;
}

export const config = { matcher: "/shop/:path*" };
