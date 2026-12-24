// The Postgres stores. Without POSTGRES_URL they run against PGlite (Postgres
// compiled to WebAssembly, in this process); with it (CI starts a Postgres
// service), against a real server through `pg`, too.
//
//   POSTGRES_URL=postgres://postgres:postgres@localhost:5432/postgres node --test tests/postgres.test.mjs
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";

import { PGlite } from "@electric-sql/pglite";

import { idempotencyStoreConformance } from "../packages/testkit/dist/index.js";
import { actionFailure } from "../packages/mutaflow/dist/index.js";
import { defineMutation } from "../packages/mutaflow/dist/next.js";
import { createMutationAction } from "../packages/mutaflow/dist/next/server.js";
import {
  createPostgresIdempotencyStore,
  createPostgresRateLimiter,
  createPostgresSagaStore,
  ensurePostgresSchema,
  postgresSchema,
  prunePostgresStores,
} from "../packages/mutaflow/dist/postgres.js";
import { createSagaRunner, defineSaga } from "../packages/mutaflow/dist/saga.js";

const POSTGRES_URL = process.env.POSTGRES_URL;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const run = `${process.pid}_${Date.now()}`;

const databases = [
  {
    name: "PGlite",
    connect: async () => {
      const db = new PGlite();
      return { client: db, close: () => db.close() };
    },
  },
];
if (POSTGRES_URL) {
  databases.push({
    name: "Postgres (pg)",
    connect: async () => {
      const { default: pg } = await import("pg");
      const pool = new pg.Pool({ connectionString: POSTGRES_URL, max: 4 });
      return { client: pool, close: () => pool.end() };
    },
  });
}

for (const database of databases) {
  describe(`Postgres stores on ${database.name}`, () => {
    let db;
    let close;
    // Tables of this run, so runs against a shared server do not meet.
    const tables = {
      idempotency: `it_idem_${run}`,
      sagas: `it_sagas_${run}`,
      rateLimits: `it_limits_${run}`,
      invalidations: `it_inval_${run}`,
    };

    before(async () => {
      ({ client: db, close } = await database.connect());
      await ensurePostgresSchema(db, tables);
      await ensurePostgresSchema(db, tables); // safe to run twice
    });

    after(async () => {
      for (const name of Object.values(tables)) await db.query(`DROP TABLE IF EXISTS "${name}"`);
      await close();
    });

    describe("conformance", () => {
      for (const check of idempotencyStoreConformance(() => createPostgresIdempotencyStore(db, { tables }), { shortTtlMs: 300 })) {
        test(check.name, check.run);
      }
    });

    test("of many concurrent claims of one key on two instances, exactly one wins", async () => {
      const instanceA = createPostgresIdempotencyStore(db, { tables });
      const instanceB = createPostgresIdempotencyStore(db, { tables });
      const key = `race:${run}`;

      const results = await Promise.all(
        Array.from({ length: 12 }, (_, index) => (index % 2 ? instanceA : instanceB).claim(key, `fp-${index}`, 60_000)),
      );

      assert.equal(results.filter((result) => result === undefined).length, 1);
      assert.equal(new Set(results.filter(Boolean).map((record) => record.fingerprint)).size, 1);
    });

    test("a retry of a saved mutation is answered from the table, on another instance", async () => {
      let saved = 0;
      const renameTodo = defineMutation({ name: "renameTodo" });
      const handler = async (input) => ({ id: input.id, title: input.title, version: (saved += 1) });
      const bindings = { revalidateTag: () => {} };
      const onA = createMutationAction(renameTodo, handler, bindings, {
        idempotency: { store: createPostgresIdempotencyStore(db, { tables }) },
      });
      const onB = createMutationAction(renameTodo, handler, bindings, {
        idempotency: { store: createPostgresIdempotencyStore(db, { tables }) },
      });
      const mutationId = `rename-${run}`;

      const first = await onA({ id: "t1", title: "Oat milk" }, { mutationId });
      const retry = await onB({ id: "t1", title: "Oat milk" }, { mutationId });

      assert.deepEqual(retry, first);
      assert.equal(saved, 1);
    });

    test("a saga stopped on one instance goes on from its last step on another", async () => {
      const log = [];
      const saga = defineSaga({
        name: "checkout",
        steps: [
          {
            name: "reserve",
            run: async () => {
              log.push("reserve");
              return "r1";
            },
            compensate: async () => {
              log.push("release");
            },
          },
          {
            name: "charge",
            run: async () => {
              log.push("charge");
              return "ch_1";
            },
          },
          {
            name: "confirm",
            run: async ({ results }) => {
              log.push("confirm");
              return { charge: results.charge };
            },
          },
        ],
      });
      const storeA = createPostgresSagaStore(db, { tables });
      let saves = 0;
      const dying = {
        get: storeA.get,
        set: async (key, state, ttl) => {
          await storeA.set(key, state, ttl);
          if ((saves += 1) === 2) throw new Error("SIGKILL");
        },
      };
      const mutationId = `saga-${run}`;

      await assert.rejects(createSagaRunner(saga, { store: dying })({}, { mutationId }), /SIGKILL/);
      const result = await createSagaRunner(saga, { store: createPostgresSagaStore(db, { tables }) })({}, { mutationId });

      assert.deepEqual(result, { charge: "ch_1" });
      assert.deepEqual(log, ["reserve", "charge", "confirm"]);
    });

    test("a failed saga is answered with the same failure on a retry", async () => {
      const saga = defineSaga({
        name: "transfer",
        steps: [{ name: "credit", run: async () => actionFailure({ code: "account_closed" }) }],
      });
      const mutationId = `transfer-${run}`;
      const first = await createSagaRunner(saga, { store: createPostgresSagaStore(db, { tables }) })({}, { mutationId });
      const retry = await createSagaRunner(saga, { store: createPostgresSagaStore(db, { tables }) })({}, { mutationId });

      assert.equal(first.code, "account_closed");
      assert.deepEqual(retry, first);
    });

    test("the rate limit is shared and its window resets", async () => {
      const limiterA = createPostgresRateLimiter(db, { tables });
      const limiterB = createPostgresRateLimiter(db, { tables });
      const key = `user-${run}`;

      const first = await limiterA.hit(key, 2, 400);
      const second = await limiterB.hit(key, 2, 400);
      const third = await limiterA.hit(key, 2, 400);

      assert.deepEqual([first.allowed, second.allowed, third.allowed], [true, true, false]);
      assert.deepEqual([first.remaining, second.remaining, third.remaining], [1, 0, 0]);
      assert.ok(third.retryAfterMs > 0 && third.retryAfterMs <= 400, `retryAfterMs ${third.retryAfterMs}`);

      await sleep(450);
      assert.equal((await limiterB.hit(key, 2, 400)).allowed, true, "a new window");
    });

    test("prune deletes expired rows only", async () => {
      const store = createPostgresIdempotencyStore(db, { tables });
      await store.claim(`short-${run}`, "fp", 50);
      await store.claim(`long-${run}`, "fp", 60_000);
      await sleep(100);

      assert.ok((await prunePostgresStores(db, tables)) >= 1);
      assert.equal((await db.query(`SELECT 1 FROM "${tables.idempotency}" WHERE key = $1`, [`short-${run}`])).rows.length, 0);
      assert.ok(await store.get(`long-${run}`));
    });
  });
}

test("table names are checked, may have a schema, and postgres.js-style clients work", async () => {
  assert.throws(() => postgresSchema({ idempotency: "x; DROP TABLE users" }), /not a valid table name/);
  assert.match(postgresSchema({ idempotency: "app.idem" })[1], /CREATE INDEX IF NOT EXISTS "idem_expires_at" ON "app"\."idem"/);

  const db = new PGlite();
  try {
    await db.query("CREATE SCHEMA app");
    // postgres.js: `(text, values) => sql.unsafe(text, values)` resolves to the rows.
    const sql = async (text, values) => (await db.query(text, values)).rows;
    const tables = { idempotency: "app.idem", sagas: "app.sagas", rateLimits: "app.limits", invalidations: "app.inval" };
    await ensurePostgresSchema(sql, tables);
    const store = createPostgresIdempotencyStore(sql, { tables });

    assert.equal(await store.claim("k", "fp", 60_000), undefined);
    await store.complete("k", { state: "done", fingerprint: "fp", result: { id: 1 } }, 60_000);
    assert.deepEqual(await store.get("k"), { state: "done", fingerprint: "fp", result: { id: 1 } });
  } finally {
    await db.close();
  }
});

if (POSTGRES_URL) {
  test("on a real server, LISTEN/NOTIFY reaches the other instance's listener connection", async () => {
    const { default: pg } = await import("pg");
    const { createInvalidationHub } = await import("../packages/mutaflow/dist/realtime.js");
    const { createPostgresInvalidationTransport } = await import("../packages/mutaflow/dist/postgres.js");
    const pool = new pg.Pool({ connectionString: POSTGRES_URL, max: 2 });
    const listeners = [new pg.Client({ connectionString: POSTGRES_URL }), new pg.Client({ connectionString: POSTGRES_URL })];
    await Promise.all(listeners.map((client) => client.connect()));
    const channel = `it_channel_${run}`;
    try {
      const [hubA, hubB] = listeners.map((listener) =>
        createInvalidationHub({ transport: createPostgresInvalidationTransport(pool, listener, { channel }) }),
      );
      const seen = [];
      hubB.subscribe((message) => seen.push(message.action));
      await sleep(100);

      await hubA.publish({ action: "renameTodo", invalidations: [{ kind: "tag", value: "todos" }] });
      for (let i = 0; i < 100 && seen.length === 0; i += 1) await sleep(10);
      assert.deepEqual(seen, ["renameTodo"]);
      hubA.close();
      hubB.close();
      await sleep(50);
    } finally {
      await Promise.all(listeners.map((client) => client.end()));
      await pool.end();
    }
  });
}

if (POSTGRES_URL) {
  test("on a real server, the invalidation log does not skip a row that commits after a later one", async () => {
    const { default: pg } = await import("pg");
    const { createPostgresInvalidationLog, ensurePostgresSchema } = await import("../packages/mutaflow/dist/postgres.js");
    const pool = new pg.Pool({ connectionString: POSTGRES_URL, max: 3 });
    const tables = { invalidations: `it_late_${run}` };
    const slow = await pool.connect();
    try {
      await ensurePostgresSchema(pool, tables);
      const log = createPostgresInvalidationLog(pool, { tables });
      const message = (action) => ({ id: action, action, invalidations: [{ kind: "tag", value: "todos" }], at: 1 });
      const start = await log.read(undefined, 100);

      // A writes first (lower seq) but commits last; B commits in between.
      await slow.query("BEGIN");
      await slow.query(`INSERT INTO "${tables.invalidations}" (message) VALUES ($1)`, [JSON.stringify(message("A"))]);
      await log.append(message("B"));

      const during = await log.read(start.cursor, 100);
      assert.deepEqual(during.messages, [], "B waits until A's transaction ends");

      await slow.query("COMMIT");
      const afterCommit = await log.read(during.cursor, 100);
      assert.deepEqual(
        afterCommit.messages.map((item) => item.action),
        ["A", "B"],
      );
    } finally {
      slow.release();
      await pool.query(`DROP TABLE IF EXISTS "it_late_${run}"`);
      await pool.end();
    }
  });
}

if (POSTGRES_URL) {
  test("on a real server, a LISTEN connection that is killed is replaced, with a reset", async () => {
    const { default: pg } = await import("pg");
    const { createInvalidationHub } = await import("../packages/mutaflow/dist/realtime.js");
    const { createPostgresInvalidationTransport } = await import("../packages/mutaflow/dist/postgres.js");
    const pool = new pg.Pool({ connectionString: POSTGRES_URL, max: 2 });
    const channel = `it_reconnect_${run}`;
    const opened = [];
    const connect = async () => {
      const client = new pg.Client({ connectionString: POSTGRES_URL });
      await client.connect();
      opened.push(client);
      return client;
    };
    const warn = console.warn;
    console.warn = () => {};
    try {
      const hub = createInvalidationHub({ transport: createPostgresInvalidationTransport(pool, connect, { channel, reconnectMs: 50 }) });
      const seen = [];
      let resets = 0;
      hub.subscribe(
        (message) => seen.push(message.action),
        () => {
          resets += 1;
        },
      );
      for (let i = 0; i < 100 && opened.length === 0; i += 1) await sleep(10);
      await sleep(100);
      assert.equal(resets, 1, "when it began to listen");

      // What a failover or an idle timeout does to the connection.
      await pool.query("SELECT pg_terminate_backend($1)", [opened[0].processID]);
      for (let i = 0; i < 200 && (opened.length < 2 || resets < 3); i += 1) await sleep(10);
      assert.equal(opened.length, 2);
      assert.equal(resets, 3, "when it dropped, and when it was back");

      await sleep(50);
      await hub.publish({ action: "renameTodo", invalidations: [{ kind: "tag", value: "todos" }] });
      for (let i = 0; i < 100 && seen.length === 0; i += 1) await sleep(10);
      assert.deepEqual(seen, ["renameTodo"]);
      hub.close();
      await sleep(50);
    } finally {
      console.warn = warn;
      await Promise.all(opened.map((client) => client.end().catch(() => {})));
      await pool.end();
    }
  });
}

if (POSTGRES_URL) {
  test("on a real server, a message over the NOTIFY limit arrives in full", async () => {
    const { default: pg } = await import("pg");
    const { createInvalidationHub } = await import("../packages/mutaflow/dist/realtime.js");
    const { createPostgresInvalidationTransport } = await import("../packages/mutaflow/dist/postgres.js");
    const pool = new pg.Pool({ connectionString: POSTGRES_URL, max: 2 });
    const listener = new pg.Client({ connectionString: POSTGRES_URL });
    await listener.connect();
    try {
      const hub = createInvalidationHub({ transport: createPostgresInvalidationTransport(pool, listener, { channel: `it_big_${run}` }) });
      const received = [];
      hub.subscribe((message) => received.push(...message.invalidations));
      await sleep(100);
      const many = Array.from({ length: 1000 }, (_, index) => ({ kind: "tag", value: `todos:${index}:${"y".repeat(20)}` }));
      await hub.publish({ action: "importTodos", invalidations: many });
      for (let i = 0; i < 100 && received.length < many.length; i += 1) await sleep(10);
      assert.deepEqual(received, many);
      hub.close();
      await sleep(50);
    } finally {
      await listener.end();
      await pool.end();
    }
  });
}

test("a LISTEN connection that reports two errors is replaced once, and does not end the process", async () => {
  const { EventEmitter } = await import("node:events");
  const { createPostgresInvalidationTransport } = await import("../packages/mutaflow/dist/postgres.js");
  const opened = [];
  const connect = async () => {
    const client = Object.assign(new EventEmitter(), { ended: 0, query: async () => {}, end: async () => void (client.ended += 1) });
    opened.push(client);
    return client;
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    const transport = createPostgresInvalidationTransport({ query: async () => ({ rows: [] }) }, connect, { reconnectMs: 5 });
    const stop = transport.subscribe(() => {});
    await sleep(20);
    // As pg does: the server's message, then the socket's error. An "error"
    // event without a listener would throw here.
    opened[0].emit("error", new Error("terminating connection due to administrator command"));
    opened[0].emit("error", new Error("read ECONNRESET"));
    opened[0].emit("end");
    await sleep(50);
    assert.equal(opened.length, 2);
    assert.equal(opened[0].ended, 1);

    stop();
    await sleep(5);
    opened[1].emit("error", new Error("read ECONNRESET"));
    assert.equal(opened[1].ended, 1);
  } finally {
    console.warn = warn;
  }
});

if (POSTGRES_URL) {
  test("on a real server, several servers may create the tables at the same moment", async () => {
    const { default: pg } = await import("pg");
    const pools = Array.from({ length: 6 }, () => new pg.Pool({ connectionString: POSTGRES_URL, max: 1 }));
    try {
      for (let round = 0; round < 5; round += 1) {
        const name = `it_race_${run}_${round}`;
        const tables = { idempotency: `${name}_a`, sagas: `${name}_b`, rateLimits: `${name}_c`, invalidations: `${name}_d` };
        const starts = await Promise.allSettled(pools.map((pool) => ensurePostgresSchema(pool, tables)));
        await pools[0].query(`DROP TABLE IF EXISTS ${Object.values(tables).join(", ")}`);
        assert.deepEqual(
          starts.filter((start) => start.status === "rejected").map((start) => start.reason.message),
          [],
        );
      }
    } finally {
      await Promise.all(pools.map((pool) => pool.end()));
    }
  });
}
