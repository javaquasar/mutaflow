import { hub } from "../../../lib/realtime";

export const dynamic = "force-dynamic";

// Server-Sent Events: for servers that can keep a stream open.
export const GET = (request: Request) => hub.sseResponse(request);
