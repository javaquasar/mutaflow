// A tiny Redis server for tests that need a real socket but no real Redis:
// RESP2 and RESP3 over TCP, with the commands mutaflow/redis and the two
// clients (ioredis, node-redis) send. Data lives in memory, keys expire.
//
// Not a Redis: no persistence, one database, EVAL only runs the rate limit
// script of mutaflow/redis. CI runs the same tests against real servers.
import net from "node:net";

const RATE_LIMIT_MARKER = "redis.call('INCR', KEYS[1])";

/** RESP2, or RESP3 after HELLO 3: nulls, maps and pushes differ. */
function encode(value, resp3 = false) {
  if (value === null || value === undefined) return resp3 ? "_\r\n" : "$-1\r\n";
  if (typeof value === "number") return `:${value}\r\n`;
  if (value instanceof Error) return `-${value.message}\r\n`;
  if (Array.isArray(value)) return `*${value.length}\r\n${value.map((item) => encode(item, resp3)).join("")}`;
  if (typeof value === "object" && value.push) {
    const items = value.push;
    return `${resp3 ? ">" : "*"}${items.length}\r\n${items.map((item) => encode(item, resp3)).join("")}`;
  }
  if (typeof value === "object" && value.map) {
    const entries = Object.entries(value.map);
    if (!resp3) return encode(entries.flat(), false);
    return `%${entries.length}\r\n${entries.map(([key, item]) => encode(key, true) + encode(item, true)).join("")}`;
  }
  if (typeof value === "object" && value.status) return `+${value.status}\r\n`;
  const text = String(value);
  return `$${Buffer.byteLength(text)}\r\n${text}\r\n`;
}

const OK = { status: "OK" };

/** Reads complete RESP arrays from a buffer; returns them and what is left. */
function parse(buffer) {
  const commands = [];
  let offset = 0;

  for (;;) {
    if (offset >= buffer.length) break;
    if (buffer[offset] !== 0x2a) {
      // An inline command (e.g. "PING\r\n").
      const end = buffer.indexOf("\r\n", offset);
      if (end === -1) break;
      commands.push(buffer.toString("utf8", offset, end).trim().split(/\s+/));
      offset = end + 2;
      continue;
    }

    const headerEnd = buffer.indexOf("\r\n", offset);
    if (headerEnd === -1) break;
    const count = Number(buffer.toString("utf8", offset + 1, headerEnd));
    let cursor = headerEnd + 2;
    const args = [];
    let complete = true;

    for (let index = 0; index < count; index += 1) {
      const lengthEnd = buffer.indexOf("\r\n", cursor);
      if (lengthEnd === -1) {
        complete = false;
        break;
      }
      const length = Number(buffer.toString("utf8", cursor + 1, lengthEnd));
      const start = lengthEnd + 2;
      if (buffer.length < start + length + 2) {
        complete = false;
        break;
      }
      args.push(buffer.toString("utf8", start, start + length));
      cursor = start + length + 2;
    }

    if (!complete) break;
    commands.push(args);
    offset = cursor;
  }

  return { commands, rest: buffer.subarray(offset) };
}

function globToRegExp(pattern) {
  return new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\?/g, ".")}$`,
  );
}

/** Starts the server on a free port of 127.0.0.1. */
export async function startMiniRedis() {
  const data = new Map();
  const subscribers = new Map(); // channel -> Set<socket>
  const sockets = new Set();

  const live = (key) => {
    const entry = data.get(key);
    if (entry && entry.expiresAt <= Date.now()) {
      data.delete(key);
      return undefined;
    }
    return entry;
  };

  function run(socket, [rawName, ...args]) {
    const name = rawName.toUpperCase();

    switch (name) {
      case "PING":
        return socket.channels.size > 0 && !socket.resp3 ? ["pong", ""] : { status: "PONG" };
      case "SELECT":
      case "CLIENT":
      case "READONLY":
        return OK;
      case "INFO":
        return "# Server\r\nredis_version:7.0.0-mini\r\n# Persistence\r\nloading:0\r\n";
      case "HELLO": {
        const version = Number(args[0] ?? 2);
        if (version !== 2 && version !== 3) return new Error("NOPROTO unsupported protocol version");
        socket.resp3 = version === 3;
        return { map: { server: "redis", version: "7.0.0", proto: version, id: 1, mode: "standalone", role: "master", modules: [] } };
      }
      case "QUIT":
        socket.end(encode(OK, socket.resp3));
        return undefined;
      case "GET":
        return live(args[0])?.value ?? null;
      case "DEL": {
        let removed = 0;
        for (const key of args) if (live(key) && data.delete(key)) removed += 1;
        return removed;
      }
      case "KEYS": {
        const pattern = globToRegExp(args[0]);
        return [...data.keys()].filter((key) => live(key) && pattern.test(key));
      }
      case "PTTL": {
        const entry = live(args[0]);
        if (!entry) return -2;
        return entry.expiresAt === Infinity ? -1 : Math.max(0, entry.expiresAt - Date.now());
      }
      case "SET": {
        const [key, value, ...flags] = args;
        const upper = flags.map((flag) => flag.toUpperCase());
        if (upper.includes("NX") && live(key)) return null;
        const px = upper.indexOf("PX");
        const ex = upper.indexOf("EX");
        const expiresAt = px >= 0 ? Date.now() + Number(flags[px + 1]) : ex >= 0 ? Date.now() + Number(flags[ex + 1]) * 1000 : Infinity;
        data.set(key, { value, expiresAt });
        return OK;
      }
      case "EVAL": {
        const [script, , key, windowMs] = args;
        if (!script.includes(RATE_LIMIT_MARKER)) return new Error("ERR mini-redis only runs the rate limit script");
        const entry = live(key);
        const count = (entry ? Number(entry.value) : 0) + 1;
        const expiresAt = entry && entry.expiresAt !== Infinity ? entry.expiresAt : Date.now() + Number(windowMs);
        data.set(key, { value: String(count), expiresAt });
        return [count, Math.max(0, expiresAt - Date.now())];
      }
      case "PUBLISH": {
        const [channel, message] = args;
        const listeners = subscribers.get(channel) ?? new Set();
        for (const subscriber of listeners) subscriber.write(encode({ push: ["message", channel, message] }, subscriber.resp3));
        return listeners.size;
      }
      case "SUBSCRIBE":
      case "UNSUBSCRIBE": {
        const replies = [];
        for (const channel of args) {
          if (name === "SUBSCRIBE") {
            socket.channels.add(channel);
            if (!subscribers.has(channel)) subscribers.set(channel, new Set());
            subscribers.get(channel).add(socket);
          } else {
            socket.channels.delete(channel);
            subscribers.get(channel)?.delete(socket);
          }
          replies.push({ push: [name.toLowerCase(), channel, socket.channels.size] });
        }
        for (const reply of replies) socket.write(encode(reply, socket.resp3));
        return undefined;
      }
      default:
        return new Error(`ERR unknown command '${rawName}'`);
    }
  }

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.channels = new Set();
    socket.resp3 = false;
    let buffer = Buffer.alloc(0);

    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const { commands, rest } = parse(buffer);
      buffer = rest;
      for (const command of commands) {
        if (command.length === 0) continue;
        const reply = run(socket, command);
        if (reply !== undefined && !socket.destroyed) socket.write(encode(reply, socket.resp3));
      }
    });
    const forget = () => {
      sockets.delete(socket);
      for (const channel of socket.channels) subscribers.get(channel)?.delete(socket);
    };
    socket.on("close", forget);
    socket.on("error", forget);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  return {
    url: `redis://127.0.0.1:${port}`,
    data,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
