import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import Redis from "ioredis";
import { RedisAdminAuth } from "../src/redis-admin.js";
import {
  RedisSessionStore,
  decodeState,
  encodeState,
  redisRetryDelay,
} from "../src/redis-store.js";
import { createHandler } from "../src/http.js";
import { SessionError } from "../src/session.js";

const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:6379";
const BASE = 1_700_000_000_000;

const probe = new Redis(TEST_REDIS_URL, {
  lazyConnect: true,
  connectTimeout: 500,
  maxRetriesPerRequest: 1,
  retryStrategy: () => null,
});
let redisAvailable = false;
try {
  await probe.connect();
  redisAvailable = (await probe.ping()) === "PONG";
} catch {
  redisAvailable = false;
} finally {
  probe.disconnect();
}

const skipWithoutRedis = redisAvailable
  ? false
  : `No Redis/Valkey test server at ${TEST_REDIS_URL}. Set TEST_REDIS_URL to run.`;

function uniquePrefix() {
  return `leodis:test:${randomUUID()}:`;
}

async function dropPrefix(store) {
  try {
    const keys = await store.redis.keys(`${store.keyPrefix}*`);
    if (keys.length > 0) {
      await store.redis.del(keys);
    }
  } catch {
    // Cleanup failure must not hide the actual test result.
  }
}

async function closeStore(store) {
  await dropPrefix(store);
  try {
    await store.close();
  } catch {
    // close() already logs and allSettled its two connections.
  }
}

async function withStore(fn, options = {}) {
  const store = new RedisSessionStore({
    url: TEST_REDIS_URL,
    keyPrefix: uniquePrefix(),
    now: () => BASE,
    ...options,
  });
  await store.connect();
  try {
    return await fn(store);
  } finally {
    await closeStore(store);
  }
}

async function withTwoStores(fn, options = {}) {
  const keyPrefix = uniquePrefix();
  const a = new RedisSessionStore({
    url: TEST_REDIS_URL,
    keyPrefix,
    now: () => BASE,
    ...options,
  });
  const b = new RedisSessionStore({
    url: TEST_REDIS_URL,
    keyPrefix,
    now: () => BASE,
    ...options,
  });
  await Promise.all([a.connect(), b.connect()]);
  try {
    return await fn(a, b, keyPrefix);
  } finally {
    await dropPrefix(a);
    await Promise.allSettled([a.close(), b.close()]);
  }
}

async function createRunning(store, { now = BASE, config = {} } = {}) {
  const created = await store.create({
    config: { durationSeconds: 600, revealIntervalSeconds: 120, startingHunterCount: 1, ...config },
    now,
  });
  const joins = [];
  for (const name of ["Ahmad", "Sara"]) {
    joins.push(
      await store.mutate(created.session.code, (session) => session.join({ name, now }))
    );
  }
  await store.mutate(created.session.code, (session) =>
    session.start({ now: now + 1000, rng: () => 0 })
  );
  return { created, joins };
}

test("a real Redis server is reachable for shared-store tests", { skip: skipWithoutRedis }, async () => {
  assert.equal(redisAvailable, true);
});

test(
  "a session is created, read, summarised and deleted in Redis",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      await store.connect();
      const created = await store.create({
        config: { durationSeconds: 600 },
        now: BASE,
      });
      assert.match(created.session.code, /^[A-Z2-9]{6}$/);
      assert.ok(created.organiserToken.length >= 32);

      assert.equal(await store.count(), 1);
      const read = await store.read(created.session.code);
      assert.equal(read.code, created.session.code);
      assert.equal(read.phase, "lobby");
      assert.equal(read.playerCount, 0);

      const joined = await store.mutate(created.session.code, (session) =>
        session.join({ name: "Ahmad", now: BASE })
      );
      assert.equal(joined.result.player.name, "Ahmad");
      assert.equal((await store.read(created.session.code)).playerCount, 1);

      const summary = await store.summary(BASE);
      assert.equal(summary.length, 1);
      assert.equal(summary[0].code, created.session.code);
      assert.equal(summary[0].players, 1);

      assert.equal(await store.delete(created.session.code), true);
      assert.equal(await store.count(), 0);
      await assert.rejects(
        store.read(created.session.code),
        (error) => error.statusCode === 404 && error.code === "session_not_found"
      );
    });
  }
);

test(
  "two stores can mutate one session without losing either update",
  { skip: skipWithoutRedis },
  async () => {
    await withTwoStores(async (a, b) => {
      const created = await a.create({ config: { durationSeconds: 600 }, now: BASE });
      const results = await Promise.all([
        a.mutate(created.session.code, (session) => session.join({ name: "Ahmad", now: BASE })),
        b.mutate(created.session.code, (session) => session.join({ name: "Sara", now: BASE })),
      ]);
      assert.deepEqual(
        results.map((entry) => entry.result.player.name).sort(),
        ["Ahmad", "Sara"]
      );
      const read = await a.read(created.session.code);
      assert.equal(read.playerCount, 2);
      assert.equal(read.seq, 2);
    });
  }
);

test(
  "a sequence change on one instance wakes a long poll on another",
  { skip: skipWithoutRedis },
  async () => {
    await withTwoStores(async (a, b) => {
      const created = await a.create({ config: { durationSeconds: 600 }, now: BASE });
      const code = created.session.code;
      const startSeq = (await a.read(code)).seq;
      const waiting = a.waitForSeq(code, startSeq, 2000);
      await delay(150);
      await b.mutate(code, (session) => session.bump(BASE + 2000));
      const started = Date.now();
      const outcome = await waiting;
      const elapsed = Date.now() - started;
      assert.deepEqual(outcome, { reset: false });
      assert.ok(elapsed < 900, `pub/sub wake took ${elapsed}ms`);
    });
  }
);

test(
  "a heartbeat does not look like a game event to a long poll",
  { skip: skipWithoutRedis },
  async () => {
    await withTwoStores(async (a, b) => {
      const { created, joins } = await createRunning(a);
      const code = created.session.code;
      const token = joins[0].result.token;
      const startSeq = (await a.read(code)).seq;
      const waiting = a.waitForSeq(code, startSeq, 400);
      await delay(100);
      await b.mutate(code, (session) => {
        const player = session.authenticatePlayer(token);
        session.heartbeat(player, BASE + 2000);
      });
      const started = Date.now();
      const outcome = await waiting;
      const elapsed = Date.now() - started;
      assert.deepEqual(outcome, { reset: false });
      assert.ok(elapsed >= 250, `heartbeat woke the long poll after ${elapsed}ms`);
      const read = await a.read(code);
      assert.equal(read.authenticatePlayer(token).lastSeenAt, BASE + 2000);
    });
  }
);

test(
  "real proximity alert state survives a Redis mutation and read",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      const { created, joins } = await createRunning(store);
      const code = created.session.code;
      const read = await store.read(code);
      const hunter = [...read.players.values()].find((player) => player.role === "hunter");
      const runner = [...read.players.values()].find((player) => player.role === "runner");
      assert.ok(hunter && runner);

      await store.mutate(code, (session) => {
        const hunterPlayer = session.authenticatePlayer(
          joins.find((entry) => entry.result.player.id === hunter.id).result.token
        );
        const runnerPlayer = session.authenticatePlayer(
          joins.find((entry) => entry.result.player.id === runner.id).result.token
        );
        session.updatePosition({
          player: hunterPlayer,
          lat: read.config.centreLat,
          lon: read.config.centreLon,
          accuracy: 5,
          now: BASE + 2000,
        });
        session.updatePosition({
          player: runnerPlayer,
          lat: read.config.centreLat,
          lon: read.config.centreLon,
          accuracy: 5,
          now: BASE + 2000,
        });
      });

      const snapshot = await store.mutate(code, (session) => {
        const viewer = session.authenticatePlayer(
          joins.find((entry) => entry.result.player.id === runner.id).result.token
        );
        return session.snapshotFor({ playerId: viewer.id, sinceSeq: 0, now: BASE + 5000 });
      });
      assert.equal(snapshot.result.alert.hunterNear, true);
      assert.equal(snapshot.result.alert.issuedCount, 1);

      const saved = await store.read(code);
      const savedRunner = saved.authenticatePlayer(
        joins.find((entry) => entry.result.player.id === runner.id).result.token
      );
      assert.equal(savedRunner.proximityAlerts, 1);
      assert.equal(savedRunner.lastProximityAlertAt, BASE + 5000);
    });
  }
);

test(
  "ranging maps are serialized as entry arrays and rebuilt on read",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      const created = await store.create({ config: { durationSeconds: 600 }, now: BASE });
      await store.mutate(created.session.code, (session) => {
        session.ranging.set("peer-a", { token: "token-a", createdAt: BASE });
        session.rangingDeliveries.set("peer-a", [{ token: "token-b", at: BASE + 1 }]);
        session.ranges.set("peer-a", { distanceMetres: 4.5, at: BASE + 2 });
      });
      const read = await store.read(created.session.code);
      assert.deepEqual(read.ranging.get("peer-a"), { token: "token-a", createdAt: BASE });
      assert.deepEqual(read.rangingDeliveries.get("peer-a"), [
        { token: "token-b", at: BASE + 1 },
      ]);
      assert.deepEqual(read.ranges.get("peer-a"), { distanceMetres: 4.5, at: BASE + 2 });
    });
  }
);

test(
  "a checksum mismatch is a 503 state corruption error",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      const created = await store.create({ config: {}, now: BASE });
      const key = store.key(created.session.code, "state");
      const envelope = JSON.parse(await store.redis.get(key));
      envelope.payload.session.phase = "ended";
      await store.redis.set(key, JSON.stringify(envelope));
      await assert.rejects(
        store.read(created.session.code),
        (error) => error.statusCode === 503 && error.code === "state_corrupt"
      );
    });
  }
);

test(
  "a state version that does not match the session is rejected",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      const created = await store.create({ config: {}, now: BASE });
      await store.redis.del(store.key(created.session.code, "version"));
      await assert.rejects(
        store.read(created.session.code),
        (error) => error.statusCode === 503 && error.code === "state_corrupt"
      );
    });
  }
);

test(
  "malformed shared-state envelopes fail closed",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      const isCorrupt = (error) => error.statusCode === 503 && error.code === "state_corrupt";
      assert.throws(() => decodeState("not-json", "ABC123"), isCorrupt);
      assert.throws(
        () => decodeState(JSON.stringify({ version: 1, checksum: "x", payload: null }), "ABC123"),
        isCorrupt
      );
      assert.throws(
        () => decodeState(encodeState({ toJSON: () => null }, BASE), "ABC123"),
        isCorrupt
      );

      const created = await store.create({ config: {}, now: BASE });
      const raw = await store.redis.get(store.key(created.session.code, "state"));
      assert.throws(() => decodeState(raw, "ZZZZZZ"), isCorrupt);
    });
  }
);

test(
  "a stale active-set entry is removed when its session is gone",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      await store.redis.zadd(store.activeKey, BASE, "GHOST1");
      assert.deepEqual(await store.summary(BASE), []);
      assert.equal(await store.redis.zscore(store.activeKey, "GHOST1"), null);
    });
  }
);

test(
  "waitForSeq handles reset, immediate answers and corrupt sequence keys",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      const created = await store.create({ config: {}, now: BASE });
      const code = created.session.code;
      assert.deepEqual(await store.waitForSeq(code, 1, 0), { reset: true });
      assert.deepEqual(await store.waitForSeq(code, 0, 0), { reset: false });

      await store.redis.set(store.key(code, "seq"), "not-a-number");
      await assert.rejects(
        store.waitForSeq(code, 0, 0),
        (error) => error.statusCode === 503 && error.code === "state_corrupt"
      );
      await store.redis.del(store.key(code, "seq"));
      await assert.rejects(
        store.waitForSeq(code, 0, 0),
        (error) => error.statusCode === 404 && error.code === "session_not_found"
      );
    });
  }
);

test(
  "a long poll falls back to its poll when no message arrives",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      const created = await store.create({ config: {}, now: BASE });
      const started = Date.now();
      const outcome = await store.waitForSeq(created.session.code, 0, 1100);
      assert.deepEqual(outcome, { reset: false });
      assert.ok(Date.now() - started >= 1000, "the poll timeout should hold the request");
    });
  }
);

test(
  "a held session lock returns a retryable 503 rather than a lost update",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(
      async (store) => {
        const created = await store.create({ config: {}, now: BASE });
        const lockKey = store.key(created.session.code, "lock");
        await store.redis.set(lockKey, "another-instance", "PX", 5000);
        try {
          await assert.rejects(
            store.mutate(created.session.code, (session) => session.bump(BASE + 1)),
            (error) => error.statusCode === 503 && error.code === "session_busy"
          );
        } finally {
          await store.redis.del(lockKey);
        }
      },
      { lockWaitMs: 20 }
    );
  }
);

test(
  "compare-and-set refuses a stale version and accepts the current one",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      const created = await store.create({ config: {}, now: BASE });
      const snapshot = await store._readRaw(created.session.code);
      const encoded = encodeState(snapshot.session, BASE);
      assert.equal(
        Number(
          await store._compareAndSet(
            created.session.code,
            snapshot.version + 1,
            encoded,
            snapshot.version + 2,
            snapshot.session.seq,
            snapshot.session.seq
          )
        ),
        0
      );
      assert.equal(
        Number(
          await store._compareAndSet(
            created.session.code,
            snapshot.version,
            encoded,
            snapshot.version + 1,
            snapshot.session.seq,
            snapshot.session.seq
          )
        ),
        1
      );
    });
  }
);

test(
  "the shared store refuses more than its configured open-session cap",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(
      async (store) => {
        await store.create({ config: {}, now: BASE });
        await store.create({ config: {}, now: BASE });
        await assert.rejects(
          store.create({ config: {}, now: BASE }),
          (error) => error.statusCode === 503 && error.code === "server_busy"
        );
      },
      { maxSessions: 2 }
    );
  }
);

test(
  "tick leases stop two instances from applying the same reveal twice",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      const { created } = await createRunning(store, {
        config: { revealIntervalSeconds: 15 },
      });
      const before = (await store.read(created.session.code)).revealsPublished;
      await Promise.all([store.tickDue(BASE + 17_000), store.tickDue(BASE + 17_000)]);
      const after = await store.read(created.session.code);
      assert.equal(after.revealsPublished, before + 1);
    });
  }
);

test(
  "sweep removes ended and abandoned sessions",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      const ended = await store.create({ config: {}, now: BASE });
      await store.mutate(ended.session.code, (session) => session.end({ now: BASE + 1000 }));
      const abandoned = await store.create({ config: {}, now: BASE });
      const removed = await store.sweep({
        now: BASE + 4 * 60 * 60 * 1000,
        retentionMinutes: 1,
        emptyLobbyMinutes: 180,
      });
      assert.equal(removed, 2);
      assert.equal(await store.count(), 0);
      await assert.rejects(
        store.read(ended.session.code),
        (error) => error.statusCode === 404
      );
      await assert.rejects(
        store.read(abandoned.session.code),
        (error) => error.statusCode === 404
      );
    });
  }
);

test(
  "sweep leaves a session alone while another instance holds its lock",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      const created = await store.create({ config: {}, now: BASE });
      await store.mutate(created.session.code, (session) => session.end({ now: BASE + 1000 }));
      const lockKey = store.key(created.session.code, "lock");
      await store.redis.set(lockKey, "another-instance", "PX", 5000);
      assert.equal(
        await store.sweep({ now: BASE + 10 * 60 * 1000, retentionMinutes: 1 }),
        0
      );
      assert.equal(await store.count(), 1);
      await store.redis.del(lockKey);
      assert.equal(
        await store.sweep({ now: BASE + 10 * 60 * 1000, retentionMinutes: 1 }),
        1
      );
      assert.equal(await store.count(), 0);
    });
  }
);

test(
  "an instance heartbeat is a short-lived key and an empty id is ignored",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      await store.recordHeartbeat("");
      assert.equal(await store.redis.exists(`${store.keyPrefix}instance::heartbeat`), 0);
      await store.recordHeartbeat("node-a");
      const key = `${store.keyPrefix}instance:node-a:heartbeat`;
      assert.match(await store.redis.get(key), /^\d{4}-\d{2}-\d{2}T/);
      assert.ok((await store.redis.ttl(key)) > 0);
    });
  }
);

test("Redis reconnection backoff is bounded", () => {
  assert.equal(redisRetryDelay(1), 100);
  assert.equal(redisRetryDelay(20), 2000);
  assert.equal(redisRetryDelay(50), 2000);
});

test("a session that cannot allocate a free code fails as retryable", async () => {
  const store = new RedisSessionStore({
    url: TEST_REDIS_URL,
    keyPrefix: uniquePrefix(),
    client: {
      status: "ready",
      on() {},
      eval: async () => 2,
    },
    subscriber: { status: "ready", on() {} },
  });
  await assert.rejects(
    store.create({ config: {}, now: BASE }),
    (error) => error.statusCode === 503 && error.code === "no_codes"
  );
});

test(
  "connection errors are logged and messages outside a subscription are ignored",
  { skip: skipWithoutRedis },
  async () => {
    const levels = [];
    const store = new RedisSessionStore({
      url: TEST_REDIS_URL,
      keyPrefix: uniquePrefix(),
      log: (level, message) => levels.push(`${level}:${message}`),
    });
    await store.connect();
    try {
      store.redis.emit("error", new Error("command socket"));
      store.subscriber.emit("error", new Error("subscriber socket"));
      store.subscriber.emit("message", store.channel("ZZZZZZ"), "1");
      assert.equal(levels.filter((entry) => entry.startsWith("warn:")).length, 2);
      const original = new SessionError(409, "conflict", "Conflict.");
      assert.equal(store.storeError(original), original);
    } finally {
      await closeStore(store);
    }
  }
);

test("lock release and subscription failures are logged without crashing", async () => {
  const levels = [];
  const url = TEST_REDIS_URL;
  const keyPrefix = uniquePrefix();
  const failingEvalStore = new RedisSessionStore({
    url,
    keyPrefix,
    log: (level, message) => levels.push(`${level}:${message}`),
    client: {
      status: "ready",
      on() {},
      eval: async () => {
        throw new Error("release failed");
      },
    },
    subscriber: { status: "ready", on() {} },
  });
  await failingEvalStore._release("lock", "token");
  assert.ok(levels.some((entry) => entry.includes("Could not release session lock")));

  const subscribeStore = new RedisSessionStore({
    url,
    keyPrefix,
    log: (level, message) => levels.push(`${level}:${message}`),
    client: { status: "ready", on() {} },
    subscriber: {
      status: "ready",
      on() {},
      subscribe: async () => {
        throw new Error("subscribe failed");
      },
    },
  });
  await assert.rejects(
    subscribeStore._subscribe("channel", () => {}),
    (error) => error.statusCode === 503 && error.code === "store_unavailable"
  );
  assert.equal(subscribeStore.subscriptions.has("channel"), false);

  const unsubscribeStore = new RedisSessionStore({
    url,
    keyPrefix,
    log: (level, message) => levels.push(`${level}:${message}`),
    client: { status: "ready", on() {} },
    subscriber: {
      status: "ready",
      on() {},
      subscribe: async () => "OK",
      unsubscribe: async () => {
        throw new Error("unsubscribe failed");
      },
    },
  });
  const remove = await unsubscribeStore._subscribe("channel", () => {});
  remove();
  remove();
  await delay(25);
  assert.ok(levels.some((entry) => entry.includes("Could not unsubscribe from session channel")));
});

test(
  "repeated compare-and-set losses surface a retryable busy error",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(
      async (store) => {
        const created = await store.create({ config: {}, now: BASE });
        store._compareAndSet = async () => 0;
        await assert.rejects(
          store.mutate(created.session.code, (session) => session.bump(BASE + 1)),
          (error) => error.statusCode === 503 && error.code === "session_busy"
        );
      },
      { maxAttempts: 2 }
    );
  }
);

test(
  "tick and sweep clear active entries whose state has disappeared",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      await store.redis.zadd(store.activeKey, BASE, "GHOSTT");
      await store.tickDue(BASE + 1);
      assert.equal(await store.redis.zscore(store.activeKey, "GHOSTT"), null);

      await store.redis.zadd(store.activeKey, BASE, "GHOSTS");
      assert.equal(await store.sweep({ now: BASE }), 0);
      assert.equal(await store.redis.zscore(store.activeKey, "GHOSTS"), null);
    });
  }
);

test(
  "summary reports corruption that is not a missing session",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      const created = await store.create({ config: {}, now: BASE });
      await store.redis.del(store.key(created.session.code, "version"));
      await assert.rejects(
        store.summary(BASE),
        (error) => error.statusCode === 503 && error.code === "state_corrupt"
      );
    });
  }
);

test(
  "the fallback poll notices a sequence that moved without a message",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      const created = await store.create({ config: {}, now: BASE });
      const waiting = store.waitForSeq(created.session.code, 0, 2600);
      await delay(1100);
      await store.redis.set(store.key(created.session.code, "seq"), "1");
      assert.deepEqual(await waiting, { reset: false });
    });
  }
);

test(
  "the fallback poll reports a sequence that moved backwards",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      const created = await store.create({ config: {}, now: BASE });
      const waiting = store.waitForSeq(created.session.code, 0, 2600);
      await delay(1100);
      await store.redis.set(store.key(created.session.code, "seq"), "-1");
      assert.deepEqual(await waiting, { reset: true });
    });
  }
);

test(
  "a duplicate wake-up message is harmless",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      const created = await store.create({ config: {}, now: BASE });
      const channel = store.channel(created.session.code);
      const waiting = store.waitForSeq(created.session.code, 0, 1000);
      for (let i = 0; i < 100 && !store.subscriptions.has(channel); i++) {
        await delay(2);
      }
      assert.equal(store.subscriptions.has(channel), true);
      store.subscriber.emit("message", channel, "1");
      store.subscriber.emit("message", channel, "1");
      assert.deepEqual(await waiting, { reset: false });
    });
  }
);

test(
  "a sweep skips while another instance holds the sweep lease",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      await store.redis.set(`${store.keyPrefix}sweep:lease`, "other", "PX", 5000);
      assert.equal(await store.sweep({ now: BASE }), 0);
    });
  }
);

test(
  "tick and sweep surface corruption instead of deleting the session",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      const created = await store.create({ config: {}, now: BASE });
      await store.redis.del(store.key(created.session.code, "version"));
      const isCorrupt = (error) => error.statusCode === 503 && error.code === "state_corrupt";
      await assert.rejects(store.tickDue(BASE + 1000), isCorrupt);
      await assert.rejects(store.sweep({ now: BASE }), isCorrupt);
      assert.equal(await store.count(), 1);
    });
  }
);

test(
  "a failed Redis close is logged instead of crashing shutdown",
  { skip: skipWithoutRedis },
  async () => {
    const levels = [];
    const store = new RedisSessionStore({
      url: TEST_REDIS_URL,
      keyPrefix: uniquePrefix(),
      log: (level, message) => levels.push(`${level}:${message}`),
      client: {
        status: "ready",
        on() {},
        quit: async () => {
          throw new Error("quit failed");
        },
      },
      subscriber: {
        status: "ready",
        on() {},
        quit: async () => {
          throw new Error("quit failed");
        },
      },
    });
    await store.close();
    assert.equal(levels.filter((entry) => entry.startsWith("warn:")).length, 2);
  }
);

test(
  "Redis errors map to a 503 shared-store error",
  { skip: skipWithoutRedis },
  async () => {
    const redis = {
      status: "ready",
      on() {},
      ping: async () => {
        throw new Error("redis is down");
      },
      quit: async () => {},
    };
    const subscriber = {
      status: "ready",
      on() {},
      ping: async () => {
        throw new Error("redis is down");
      },
      quit: async () => {},
    };
    const store = new RedisSessionStore({
      url: TEST_REDIS_URL,
      keyPrefix: uniquePrefix(),
      client: redis,
      subscriber,
    });
    await assert.rejects(
      store.connect(),
      (error) => error.statusCode === 503 && error.code === "store_unavailable"
    );
    await store.close();
  }
);

test(
  "RedisAdminAuth validates its dependencies and rejects malformed tokens",
  { skip: skipWithoutRedis },
  async () => {
    assert.throws(() => new RedisAdminAuth({ code: "LETSGO" }), /Redis client/);
    assert.throws(() => new RedisAdminAuth({ redis: {} }), /non-empty code/);
    await withStore(async (store) => {
      const admin = new RedisAdminAuth({
        redis: store.redis,
        keyPrefix: store.keyPrefix,
        code: "LETSGO",
        maxFailures: 99,
      });
      assert.equal(await admin.authenticate(""), false);
      assert.equal(await admin.authenticate("x".repeat(257)), false);
      assert.equal(await admin.authenticate("a-token-that-was-never-issued"), false);
      const original = new SessionError(400, "bad_request", "Bad request.");
      assert.equal(admin.storeError(original), original);
      assert.equal(await admin.login("", { clientKey: "198.51.100.9" }).then((r) => r.ok), false);
      assert.equal(
        await admin.login("x".repeat(129), { clientKey: "198.51.100.9" }).then((r) => r.ok),
        false
      );
    });
  }
);

test(
  "RedisAdminAuth turns Redis failures into 503 errors",
  { skip: skipWithoutRedis },
  async () => {
    const isUnavailable = (error) =>
      error.statusCode === 503 && error.code === "store_unavailable";
    const getFailure = {
      get: async () => {
        throw new Error("redis is down");
      },
    };
    await assert.rejects(
      new RedisAdminAuth({ redis: getFailure, code: "LETSGO" }).isRateLimited("client"),
      isUnavailable
    );
    await assert.rejects(
      new RedisAdminAuth({ redis: getFailure, code: "LETSGO" }).authenticate("token"),
      isUnavailable
    );
    const evalFailure = {
      eval: async () => {
        throw new Error("redis is down");
      },
    };
    await assert.rejects(
      new RedisAdminAuth({ redis: evalFailure, code: "LETSGO" }).recordFailure("client"),
      isUnavailable
    );
    const loginFailure = {
      get: async () => null,
      del: async () => {
        throw new Error("redis is down");
      },
    };
    await assert.rejects(
      new RedisAdminAuth({ redis: loginFailure, code: "LETSGO" }).login("LETSGO"),
      isUnavailable
    );
  }
);

test(
  "admin tokens and login throttling are shared between instances",
  { skip: skipWithoutRedis },
  async () => {
    await withStore(async (store) => {
      const a = new RedisAdminAuth({
        redis: store.redis,
        keyPrefix: store.keyPrefix,
        code: "LETSGO",
        now: () => BASE,
        ttlMs: 60_000,
        maxFailures: 2,
      });
      const b = new RedisAdminAuth({
        redis: store.redis,
        keyPrefix: store.keyPrefix,
        code: "LETSGO",
        now: () => BASE,
        ttlMs: 60_000,
        maxFailures: 2,
      });

      const login = await a.login("LETSGO", { now: BASE, clientKey: "198.51.100.1" });
      assert.equal(login.ok, true);
      assert.equal(await b.authenticate(login.token, BASE + 1000), true);
      assert.equal(await b.authenticate(login.token, BASE + 60_001), false);

      assert.deepEqual(
        await b.login("WRONG", { now: BASE, clientKey: "198.51.100.2" }),
        { ok: false, reason: "invalid_code" }
      );
      assert.deepEqual(
        await a.login("WRONG", { now: BASE, clientKey: "198.51.100.2" }),
        { ok: false, reason: "invalid_code" }
      );
      assert.deepEqual(
        await b.login("LETSGO", { now: BASE, clientKey: "198.51.100.2" }),
        { ok: false, reason: "rate_limited" }
      );
      a.prune();
      b.prune();
    });
  }
);

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

async function closeServer(server) {
  await new Promise((resolve) => server.close(resolve));
}

async function api(baseUrl, path, { method = "GET", body, token } = {}) {
  const headers = {};
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, json, text };
}

test(
  "two HTTP instances share a session, its long polls and its admin token",
  { skip: skipWithoutRedis },
  async () => {
    await withTwoStores(async (a, b, keyPrefix) => {
      const adminA = new RedisAdminAuth({
        redis: a.redis,
        keyPrefix,
        code: "LETSGO",
        now: () => Date.now(),
      });
      const adminB = new RedisAdminAuth({
        redis: b.redis,
        keyPrefix,
        code: "LETSGO",
        now: () => Date.now(),
      });
      const first = await listen(
        createHandler({ store: a, admin: adminA, push: { vapid: null, subject: "" } })
      );
      const second = await listen(
        createHandler({ store: b, admin: adminB, push: { vapid: null, subject: "" } })
      );
      try {
        const created = await api(first.baseUrl, "/v1/sessions", {
          method: "POST",
          body: {
            config: {
              durationSeconds: 600,
              revealIntervalSeconds: 60,
              startingHunterCount: 1,
            },
          },
        });
        assert.equal(created.status, 201, created.text);
        const code = created.json.code;

        const [joinedA, joinedB] = await Promise.all([
          api(first.baseUrl, `/v1/sessions/${code}/join`, {
            method: "POST",
            body: { name: "Ahmad" },
          }),
          api(second.baseUrl, `/v1/sessions/${code}/join`, {
            method: "POST",
            body: { name: "Sara" },
          }),
        ]);
        assert.equal(joinedA.status, 201, joinedA.text);
        assert.equal(joinedB.status, 201, joinedB.text);

        const started = await api(first.baseUrl, `/v1/sessions/${code}/start`, {
          method: "POST",
          token: created.json.organiserToken,
          body: {},
        });
        assert.equal(started.status, 200, started.text);

        const synced = await api(second.baseUrl, "/v1/sync", {
          method: "POST",
          token: joinedA.json.playerToken,
          body: { code, lastSeq: 0, waitMs: 0 },
        });
        assert.equal(synced.status, 200, synced.text);
        assert.equal(synced.json.snapshot.phase, "running");
        assert.equal(synced.json.snapshot.you.id, joinedA.json.playerId);
        assert.equal(synced.json.snapshot.players.length, 2);

        const waitFrom = synced.json.snapshot.seq;
        const pending = api(first.baseUrl, "/v1/sync", {
          method: "POST",
          token: joinedA.json.playerToken,
          body: { code, lastSeq: waitFrom, waitMs: 2000 },
        });
        await delay(150);
        const announced = await api(second.baseUrl, `/v1/sessions/${code}/announce`, {
          method: "POST",
          token: created.json.organiserToken,
          body: { message: "The hunt is on." },
        });
        assert.equal(announced.status, 200, announced.text);
        const longPoll = await pending;
        assert.equal(longPoll.status, 200, longPoll.text);
        assert.equal(longPoll.json.unchanged, false);
        assert.ok(
          longPoll.json.snapshot.events.some((event) => event.message === "The hunt is on."),
          "cross-instance long poll should carry the announcement"
        );

        const login = await api(first.baseUrl, "/v1/admin/login", {
          method: "POST",
          body: { code: "LETSGO" },
        });
        assert.equal(login.status, 200, login.text);
        const listed = await api(second.baseUrl, "/v1/admin/sessions", {
          token: login.json.adminToken,
        });
        assert.equal(listed.status, 200, listed.text);
        assert.ok(listed.json.sessions.some((session) => session.code === code));
      } finally {
        await Promise.all([closeServer(first.server), closeServer(second.server)]);
      }
    });
  }
);
