// A TCP proxy for fault tests: put it between a client and a server, then cut
// every connection (a server restart, a network partition) or slow them down.
import net from "node:net";

/** Proxies 127.0.0.1:<random port> to `target` (`redis://host:port`). */
export async function startFlakyProxy(target) {
  const { hostname, port } = new URL(target);
  const pairs = new Set();
  let down = false;
  let latencyMs = 0;

  /** Forwards chunks from one socket to another, `latencyMs` late, in order. */
  const pipe = (from, to) => {
    from.on("data", (chunk) => {
      if (latencyMs === 0) {
        to.write(chunk);
        return;
      }
      setTimeout(() => {
        if (!to.destroyed) to.write(chunk);
      }, latencyMs);
    });
  };

  const server = net.createServer((client) => {
    if (down) {
      client.destroy();
      return;
    }

    const upstream = net.connect(Number(port), hostname === "localhost" ? "127.0.0.1" : hostname);
    const pair = { client, upstream };
    pairs.add(pair);
    pipe(client, upstream);
    pipe(upstream, client);

    const close = () => {
      pairs.delete(pair);
      client.destroy();
      upstream.destroy();
    };
    client.on("close", close);
    upstream.on("close", close);
    client.on("error", close);
    upstream.on("error", close);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  return {
    url: `redis://127.0.0.1:${server.address().port}`,
    /** Drops every open connection and refuses new ones until `restore()`. */
    cut() {
      down = true;
      for (const { client, upstream } of pairs) {
        client.destroy();
        upstream.destroy();
      }
      pairs.clear();
    },
    restore() {
      down = false;
    },
    /** Delays every chunk, both ways, by `ms`. */
    setLatency(ms) {
      latencyMs = ms;
    },
    get connections() {
      return pairs.size;
    },
    async close() {
      this.cut();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
