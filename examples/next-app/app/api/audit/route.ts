import { connection } from "next/server";

import { auditEntries } from "../../../lib/audit";

// The audit entries the action client wrote, newest first: open
// /api/audit after a few mutations to see who did what and how it ended.
export async function GET() {
  // Read at request time, not prerendered at build.
  await connection();
  return Response.json(auditEntries());
}
