import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import Redis from "ioredis";
import { generateVapidKeys } from "../src/webpush.js";

const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:6379";
const SERVER_ROOT = fileURLToPath(new URL("..", import.meta.url));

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

async function reservePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function capture(child) {
  const state = { stdout: "", stderr: "" };
  child.stdout.on("data", (chunk) => {
    state.stdout = `${state.stdout}${chunk}`.slice(-20000);
  });
  child.stderr.on("data", (chunk) => {
    state.stderr = `${state.stderr}${chunk}`.slice(-20000);
  });
  return state;
}

function startServer({ port, instanceId, keyPrefix, vapid }) {
  const child = spawn(process.execPath, ["src/index.js"], {
    cwd: SERVER_ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DATA_DIR: "",
      LOG_LEVEL: "info",
      SESSION_STORE: "redis",
      REDIS_URL: TEST_REDIS_URL,
      REDIS_KEY_PREFIX: keyPrefix,
      INSTANCE_ID: instanceId,
      ADMIN_CODE: "LETSGO",
      VAPID_PRIVATE_KEY: vapid.privateKey,
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_SUBJECT: "mailto:test@example.com",
      TICK_INTERVAL_MS: "200",
      PERSIST_INTERVAL_MS: "500",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  return { child, output: capture(child), baseUrl: `http://127.0.0.1:${port}` };
}

async function waitForServer(instance, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (instance.child.exitCode !== null) {
      throw new Error(
        `Server ${instance.child.pid} exited with ${instance.child.exitCode}.\n` +
          `stdout:\n${instance.output.stdout}\nstderr:\n${instance.output.stderr}`
      );
    }
    try {
      const response = await fetch(`${instance.baseUrl}/healthz`, {
        signal: AbortSignal.timeout(500),
      });
      if (response.status === 200) {
        return;
      }
    } catch {
      // The listener is not up yet.
    }
    await delay(50);
  }
  throw new Error(
    `Server ${instance.child.pid} did not become ready.\n` +
      `stdout:\n${instance.output.stdout}\nstderr:\n${instance.output.stderr}`
  );
}

async function stopServer(instance) {
  if (!instance || instance.child.exitCode !== null) {
    return;
  }
  const exited = new Promise((resolve) => instance.child.once("exit", resolve));
  instance.child.kill();
  await Promise.race([exited, delay(3000)]);
  if (instance.child.exitCode === null) {
    instance.child.kill("SIGKILL");
    await Promise.race([exited, delay(1000)]);
  }
}

async function dropPrefix(keyPrefix) {
  const client = new Redis(TEST_REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
  });
  try {
    await client.connect();
    const keys = await client.keys(`${keyPrefix}*`);
    if (keys.length > 0) {
      await client.del(keys);
    }
  } catch {
    // Cleanup failure must not hide the actual test result.
  } finally {
    client.disconnect();
  }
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
    signal: AbortSignal.timeout(10000),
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

async function waitForHeartbeat(client, key, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await client.exists(key)) === 1) {
      return;
    }
    await delay(50);
  }
  throw new Error(`No heartbeat at ${key}`);
}

test(
  "two real server processes share sessions, long polls and admin auth through Redis",
  { skip: skipWithoutRedis, timeout: 30000 },
  async () => {
    const keyPrefix = `leodis:test:${randomUUID()}:`;
    const vapid = generateVapidKeys();
    const ports = await Promise.all([reservePort(), reservePort()]);
    const first = startServer({
      port: ports[0],
      instanceId: "process-a",
      keyPrefix,
      vapid,
    });
    const second = startServer({
      port: ports[1],
      instanceId: "process-b",
      keyPrefix,
      vapid,
    });
    const redis = new Redis(TEST_REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
    });

    try {
      await Promise.all([waitForServer(first), waitForServer(second)]);
      assert.notEqual(first.child.pid, second.child.pid);

      await redis.connect();
      await Promise.all([
        waitForHeartbeat(redis, `${keyPrefix}instance:process-a:heartbeat`),
        waitForHeartbeat(redis, `${keyPrefix}instance:process-b:heartbeat`),
      ]);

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

      const [joinedFirst, joinedSecond] = await Promise.all([
        api(first.baseUrl, `/v1/sessions/${code}/join`, {
          method: "POST",
          body: { name: "Ahmad" },
        }),
        api(second.baseUrl, `/v1/sessions/${code}/join`, {
          method: "POST",
          body: { name: "Sara" },
        }),
      ]);
      assert.equal(joinedFirst.status, 201, joinedFirst.text);
      assert.equal(joinedSecond.status, 201, joinedSecond.text);

      const started = await api(first.baseUrl, `/v1/sessions/${code}/start`, {
        method: "POST",
        token: created.json.organiserToken,
        body: {},
      });
      assert.equal(started.status, 200, started.text);

      const synced = await api(second.baseUrl, "/v1/sync", {
        method: "POST",
        token: joinedFirst.json.playerToken,
        body: { code, lastSeq: 0, waitMs: 0 },
      });
      assert.equal(synced.status, 200, synced.text);
      assert.equal(synced.json.snapshot.phase, "running");
      assert.equal(synced.json.snapshot.you.id, joinedFirst.json.playerId);
      assert.equal(synced.json.snapshot.players.length, 2);

      const waitFrom = synced.json.snapshot.seq;
      const pending = api(first.baseUrl, "/v1/sync", {
        method: "POST",
        token: joinedFirst.json.playerToken,
        body: { code, lastSeq: waitFrom, waitMs: 5000 },
      });
      await delay(200);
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
        "a long poll on process A should receive an announcement committed on process B"
      );

      const login = await api(second.baseUrl, "/v1/admin/login", {
        method: "POST",
        body: { code: "LETSGO" },
      });
      assert.equal(login.status, 200, login.text);
      const listed = await api(first.baseUrl, "/v1/admin/sessions", {
        token: login.json.adminToken,
      });
      assert.equal(listed.status, 200, listed.text);
      assert.ok(listed.json.sessions.some((session) => session.code === code));
    } finally {
      redis.disconnect();
      await Promise.allSettled([stopServer(first), stopServer(second)]);
      await dropPrefix(keyPrefix);
    }
  }
);
