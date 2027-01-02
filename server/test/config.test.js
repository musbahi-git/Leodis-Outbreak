import assert from "node:assert/strict";
import { test } from "node:test";
import { loadEnv } from "../src/config.js";

test("loadEnv has safe single-instance defaults", () => {
  const env = loadEnv({});
  assert.equal(env.port, 8080);
  assert.equal(env.host, "0.0.0.0");
  assert.equal(env.dataDir, "./data");
  assert.equal(env.logLevel, "info");
  assert.equal(env.tickIntervalMs, 500);
  assert.equal(env.persistIntervalMs, 5000);
  assert.equal(env.sessionRetentionMinutes, 120);
  assert.equal(env.adminCode, "LETSGO");
  assert.equal(env.sessionStore, "file");
  assert.equal(env.redisUrl, "");
  assert.equal(env.redisKeyPrefix, "leodis:");
  assert.equal(env.instanceId, "");
});

test("loadEnv reads shared-store settings and normalises empty values", () => {
  const env = loadEnv({
    PORT: "9090",
    HOST: "127.0.0.1",
    DATA_DIR: "",
    LOG_LEVEL: "debug",
    TICK_INTERVAL_MS: "250",
    PERSIST_INTERVAL_MS: "1000",
    SESSION_RETENTION_MINUTES: "15",
    ADMIN_CODE: "CUSTOM",
    SESSION_STORE: " REDIS ",
    REDIS_URL: " redis://cache:6379 ",
    REDIS_KEY_PREFIX: "",
    INSTANCE_ID: " ",
    RENDER_INSTANCE_ID: "render-1",
    FLY_ALLOC_ID: "fly-1",
  });
  assert.equal(env.port, 9090);
  assert.equal(env.host, "127.0.0.1");
  assert.equal(env.dataDir, "");
  assert.equal(env.logLevel, "debug");
  assert.equal(env.tickIntervalMs, 250);
  assert.equal(env.persistIntervalMs, 1000);
  assert.equal(env.sessionRetentionMinutes, 15);
  assert.equal(env.adminCode, "CUSTOM");
  assert.equal(env.sessionStore, "redis");
  assert.equal(env.redisUrl, "redis://cache:6379");
  assert.equal(env.redisKeyPrefix, "leodis:");
  assert.equal(env.instanceId, "render-1");
});

test("loadEnv falls back to a Fly allocation id when no instance id is set", () => {
  assert.equal(loadEnv({ FLY_ALLOC_ID: "fly-2" }).instanceId, "fly-2");
});
