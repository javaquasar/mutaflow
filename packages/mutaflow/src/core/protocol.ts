/**
 * The version of mutaflow's wire formats: the HTTP request and answer, the
 * `ActionFailure` object, recordings, outbox entries, idempotency records and
 * realtime messages (docs/STABILITY.md lists them). It changes only when one
 * of them changes in a way an older reader cannot handle; a minor or major
 * release of the packages alone does not change it.
 */
export const PROTOCOL_VERSION = 1;
