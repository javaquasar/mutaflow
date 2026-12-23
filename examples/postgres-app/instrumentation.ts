// Runs once when a server starts, before it takes requests: creates the
// tables. Several servers may start at the same moment on an empty database.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { prepareDatabase } = await import("./lib/db");
    await prepareDatabase();
  }
}
