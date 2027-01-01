// Server entry point: wires the store, the HTTP handler, the game tick and persistence.

import { createServer } from "node:http";
import { AdminAuth } from "./admin.js";
import { loadEnv } from "./config.js";
import { createHandler } from "./http.js";
import { loadVapidKeys } from "./pushkeys.js";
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
  const store = new SessionStore({ log });

  if (env.dataDir) {
    await store.loadFromDisk(env.dataDir);
  }

  if (!process.env.ADMIN_CODE) {
    log("warn", "ADMIN_CODE is not set, so the default admin passcode is in use. Set it for a real event.");
  }

  const push = loadVapidKeys({ log });

  const server = createServer(
    createHandler({
      store,
      log,
      admin: new AdminAuth({ code: env.adminCode }),
      push,
    })
  );

  // Long-poll requests are held open deliberately, so keep the socket alive long enough.
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 70000;
  server.requestTimeout = 60000;

  const tickTimer = setInterval(() => {
    const now = Date.now();
    store.tickAll(now);
  }, Math.max(100, env.tickIntervalMs));
  tickTimer.unref?.();

  let sweepCounter = 0;
  const sweepTimer = setInterval(() => {
    sweepCounter += 1;
    if (sweepCounter < 12) {
      return;
    }
    sweepCounter = 0;
    store.sweep({ retentionMinutes: env.sessionRetentionMinutes });
  }, 10000);
  sweepTimer.unref?.();

  let persisting = false;
  const persistTimer = setInterval(async () => {
    if (persisting || !env.dataDir || !store.dirty) {
      return;
    }
    persisting = true;
    try {
      await store.saveToDisk(env.dataDir);
    } finally {
      persisting = false;
    }
  }, Math.max(500, env.persistIntervalMs));
  persistTimer.unref?.();

  server.listen(env.port, env.host, () => {
    log("info", `Leodis: Outbreak server listening on http://${env.host}:${env.port}`);
    log("info", `Sessions restored: ${store.size}. Persistence: ${env.dataDir || "disabled"}`);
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
    clearInterval(persistTimer);
    await new Promise((resolve) => server.close(resolve));
    if (env.dataDir) {
      store.dirty = true;
      await store.saveToDisk(env.dataDir);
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
