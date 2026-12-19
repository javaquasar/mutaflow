import { cookies } from "next/headers";

export const DEMO_USER_COOKIE = "demo-user";

export type DemoUser = { id: string };

/** The user of this request, from the cookie proxy.ts sets; null without one. */
export async function currentUser(): Promise<DemoUser | null> {
  const id = (await cookies()).get(DEMO_USER_COOKIE)?.value;
  return id ? { id } : null;
}
