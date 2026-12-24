import { hub } from "../../../lib/realtime";

export const dynamic = "force-dynamic";

// The same messages for browsers that ask now and then: for serverless hosts.
export const GET = (request: Request) => hub.pollResponse(request);
