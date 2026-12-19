import type { AuditEntry } from "mutaflow/next/server";

// The audit log of the demo: in memory, the newest 200 entries, one list per
// server process. A real app writes to a table or a log pipeline.
const globalLog = globalThis as typeof globalThis & { __exampleAuditLog?: AuditEntry[] };
const entries = (globalLog.__exampleAuditLog ??= []);

export function recordAudit(entry: AuditEntry) {
  entries.unshift(entry);
  entries.length = Math.min(entries.length, 200);
}

export function auditEntries(): readonly AuditEntry[] {
  return entries;
}
