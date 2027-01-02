// Server entry point: wires the store, the HTTP handler, the game tick and persistence.

import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { AdminAuth } from "./admin.js";
import { loadEnv } from "./config.js";
import { createHandler } from "./http.js";
import { loadVapidKeys } from "./pushkeys.js";
import { RedisAdminAuth } from "./redis-admin.js";
import { RedisSessionStore } from "./redis-store.js";
import { asRepository } from "./repository.js";
import { SessionStore } from "./store.js";

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function createLogger(level) {
  const threshold = LEVELS[level] ?? LEVELS.info;
  return function log(levelName, message, meta) {
    if ((LEVELS[levelName] ?? LEVELS.info) < threshold) {
      return;
    }
    const line = `[${new Date().toISOString()}] ${levelName.toUpperCase()} ${message}`;
    if (meta && Object.keys(meta).length > 0) {
      console.log(line, JSON.stringify(meta));
    } else {
      console.log(line);
    }
  };
}

async function main() {
  const env = loadEnv();
  const log = createLogger(env.logLevel);
  if (!["file", "redis"].includes(env.sessionStore)) {
    throw new Error(`SESSION_STORE must be "file" or "redis", not "${env.sessionStore}".`);
  }

  const instanceId = env.instanceId || randomUUID();
  let fileStore = null;
  let store;
  let admin;
  let push;

  if (env.sessionStore === "redis") {
    if (!env.redisUrl) {
      throw new Error("SESSION_STORE=redis requires REDIS_URL.");
    }
    push = loadVapidKeys({ log, requireStable: true });
    if (!push.vapid) {
      throw new Error(
        "Shared mode requires a valid, stable VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY."
      );
    }
    store = new RedisSessionStore({
      url: env.redisUrl,
      keyPrefix: env.redisKeyPrefix,
      now: Date.now,
      log,
      tickIntervalMs: env.tickIntervalMs,
    });
    await store.connect();
    admin = new RedisAdminAuth({
      redis: store.redis,
      keyPrefix: env.redisKeyPrefix,
      code: env.adminCode,
      log,
    });
  } else {
    fileStore = new SessionStore({ log });
    if (env.dataDir) {
      await fileStore.loadFromDisk(env.dataDir);
    }
    store = asRepository(fileStore);
    admin = new AdminAuth({ code: env.adminCode });
    push = loadVapidKeys({ log });
  }

  if (!process.env.ADMIN_CODE) {
    log("warn", "ADMIN_CODE is not set, so the default admin passcode is in use. Set it for a real event.");
  }

  const server = createServer(
    createHandler({
      store,
      log,
      admin,
      push,
    })
  );

  // Long-poll requests are held open deliberately, so keep the socket alive long enough.
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 70000;
  server.requestTimeout = 60000;

  let ticking = false;
  const tickTimer = setInterval(() => {
    if (ticking) {
      return;
    }
    ticking = true;
    void store
      .tickDue(Date.now())
      .catch((error) => log("warn", "Game tick failed", { error: String(error) }))
      .finally(() => {
        ticking = false;
      });
  }, Math.max(100, env.tickIntervalMs));
  tickTimer.unref?.();

  let sweeping = false;
  let sweepCounter = 0;
  const sweepTimer = setInterval(() => {
    sweepCounter += 1;
    if (sweepCounter < 12) {
      return;
    }
    sweepCounter = 0;
    if (sweeping) {
      return;
    }
    sweeping = true;
    void store
      .sweep({ retentionMinutes: env.sessionRetentionMinutes })
      .catch((error) => log("warn", "Session sweep failed", { error: String(error) }))
      .finally(() => {
        sweeping = false;
      });
  }, 10000);
  sweepTimer.unref?.();

  let persisting = false;
  const persistTimer = fileStore
    ? setInterval(async () => {
        if (persisting || !env.dataDir || !fileStore.dirty) {
          return;
        }
        persisting = true;
        try {
          await fileStore.saveToDisk(env.dataDir);
        } finally {
          persisting = false;
        }
      }, Math.max(500, env.persistIntervalMs))
    : null;
  persistTimer?.unref?.();

  let heartbeatTimer = null;
  if (env.sessionStore === "redis") {
    const beat = () => {
      void store
        .recordHeartbeat(instanceId)
        .catch((error) => log("warn", "Instance heartbeat failed", { error: String(error) }));
    };
    beat();
    heartbeatTimer = setInterval(beat, 10000);
    heartbeatTimer.unref?.();
  }

  server.listen(env.port, env.host, () => {
    log("info", `Leodis: Outbreak server listening on http://${env.host}:${env.port}`);
    if (fileStore) {
      log("info", `Sessions restored: ${fileStore.size}. Persistence: ${env.dataDir || "disabled"}`);
    } else {
      log("info", "Shared session store connected", {
        prefix: env.redisKeyPrefix,
        instanceId,
      });
    }
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    log("info", `Received ${signal}, shutting down`);
    clearInterval(tickTimer);
    clearInterval(sweepTimer);
    if (persistTimer) {
      clearInterval(persistTimer);
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
    }
    await new Promise((resolve) => server.close(resolve));
    if (fileStore && env.dataDir) {
      fileStore.dirty = true;
      await fileStore.saveToDisk(env.dataDir);
    }
    if (typeof store.close === "function") {
      await store.close();
    }
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("unhandledRejection", (reason) => {
    log("error", "Unhandled promise rejection", { error: String(reason) });
  });
}

main().catch((error) => {
  console.error("Fatal startup error", error);
  process.exit(1);
});
