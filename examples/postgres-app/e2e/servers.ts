import { spawn, type ChildProcess } from "node:child_process";

export const SERVERS = { one: "http://localhost:3240", two: "http://localhost:3241" };

/** A third server that a test may kill. */
export async function startServer(port: number, env: Record<string, string> = {}): Promise<{ url: string; process: ChildProcess }> {
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port)], {
    env: { ...process.env, ...env },
    stdio: "ignore",
  });
  const url = `http://localhost:${port}`;

  for (let i = 0; i < 100; i += 1) {
    const ready = await fetch(`${url}/shop/ready`).then(
      (response) => response.ok,
      () => false,
    );
    if (ready) return { url, process: child };
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  child.kill("SIGKILL");
  throw new Error(`No server on ${port}.`);
}
