import { connection } from "next/server";

import { hub } from "../../../lib/realtime";

// The stream of invalidations for subscribeToInvalidations in the browser
// (LiveRefresh). A browser that reconnects sends Last-Event-ID and gets what
// it missed, or a reset when that is no longer kept.
export async function GET(request: Request) {
  // A stream per request, never prerendered at build.
  await connection();
  return hub.sseResponse(request);
}
