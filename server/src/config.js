// Configuration: server environment and per-session rules.
//
// Out-of-range values are clamped rather than rejected, and the applied config is returned to
// the organiser, so a typo can never leave a session in an unplayable state mid-event.

import { isFiniteNumber, isValidLatitude, isValidLongitude } from "./geo.js";

/**
 * Default play area: Woodhouse Moor main park, Leeds.
 * Centre taken from the park's recorded position (53.81083 N, 1.56111 W, Wikipedia/OSM) and
 * rounded; the default radius keeps the circle inside the park's ~500 x 680 m footprint.
 * Survey the exact boundary before the event and override these per session.
 */
export const DEFAULT_CENTRE = { lat: 53.81083, lon: -1.56111 };
export const DEFAULT_AREA_RADIUS_METRES = 280;

/**
 * Passcode for the admin panel. It is checked on the server and can be overridden with the
 * ADMIN_CODE environment variable, which is what a real event should do.
 */
export const DEFAULT_ADMIN_CODE = "LETSGO";

/** Hard ceiling on open sessions, enforced by both the memory and shared stores. */
export const MAX_SESSIONS = 500;

export const DEFAULT_SESSION_CONFIG = Object.freeze({
  durationSeconds: 1800,
  revealIntervalSeconds: 120,
  captureRadiusMetres: 12,
  areaRadiusMetres: DEFAULT_AREA_RADIUS_METRES,
  centreLat: DEFAULT_CENTRE.lat,
  centreLon: DEFAULT_CENTRE.lon,
  /** 0 means "choose automatically from the player count at start". */
  startingHunterCount: 0,
  stalePositionSeconds: 20,
  disconnectAfterSeconds: 45,
  boundaryStrikeLimit: 3,
  maxSpeedMetresPerSecond: 12,
});

function clampNumber(value, min, max, fallback) {
  if (!isFiniteNumber(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, value));
}

/**
 * Applies defaults and clamps to an organiser-supplied config.
 * Unknown keys are dropped so a client cannot smuggle state into the session.
 */
export function normaliseConfig(input) {
  const source = input && typeof input === "object" ? input : {};
  const d = DEFAULT_SESSION_CONFIG;

  const centreLat = isValidLatitude(source.centreLat) ? source.centreLat : d.centreLat;
  const centreLon = isValidLongitude(source.centreLon) ? source.centreLon : d.centreLon;

  return {
    durationSeconds: clampNumber(source.durationSeconds, 60, 21600, d.durationSeconds),
    revealIntervalSeconds: clampNumber(
      source.revealIntervalSeconds,
      15,
      3600,
      d.revealIntervalSeconds
    ),
    captureRadiusMetres: clampNumber(
      source.captureRadiusMetres,
      3,
      60,
      d.captureRadiusMetres
    ),
    areaRadiusMetres: clampNumber(source.areaRadiusMetres, 30, 3000, d.areaRadiusMetres),
    centreLat,
    centreLon,
    startingHunterCount: Math.round(
      clampNumber(source.startingHunterCount, 0, 200, d.startingHunterCount)
    ),
    stalePositionSeconds: clampNumber(
      source.stalePositionSeconds,
      5,
      180,
      d.stalePositionSeconds
    ),
    disconnectAfterSeconds: clampNumber(
      source.disconnectAfterSeconds,
      15,
      600,
      d.disconnectAfterSeconds
    ),
    boundaryStrikeLimit: Math.round(
      clampNumber(source.boundaryStrikeLimit, 1, 10, d.boundaryStrikeLimit)
    ),
    maxSpeedMetresPerSecond: clampNumber(
      source.maxSpeedMetresPerSecond,
      4,
      40,
      d.maxSpeedMetresPerSecond
    ),
  };
}

/** Public view of a config, safe to hand to any client. */
export function publicConfig(config) {
  return {
    durationSeconds: config.durationSeconds,
    revealIntervalSeconds: config.revealIntervalSeconds,
    captureRadiusMetres: config.captureRadiusMetres,
    areaRadiusMetres: config.areaRadiusMetres,
    startingHunterCount: config.startingHunterCount,
    stalePositionSeconds: config.stalePositionSeconds,
    disconnectAfterSeconds: config.disconnectAfterSeconds,
  };
}

/** Server environment. Every value has a safe default so `node src/index.js` just works. */
export function loadEnv(env = process.env) {
  const instanceId =
    [env.INSTANCE_ID, env.RENDER_INSTANCE_ID, env.FLY_ALLOC_ID]
      .map((value) => String(value ?? "").trim())
      .find((value) => value.length > 0) ?? "";
  return {
    port: Number.parseInt(env.PORT ?? "8080", 10),
    host: env.HOST ?? "0.0.0.0",
    /** Where the session snapshot is written. Empty string disables persistence. */
    dataDir: env.DATA_DIR ?? "./data",
    logLevel: env.LOG_LEVEL ?? "info",
    /** Housekeeping cadence for the game tick. */
    tickIntervalMs: Number.parseInt(env.TICK_INTERVAL_MS ?? "500", 10),
    /** Persist the whole store at most this often, and only when something changed. */
    persistIntervalMs: Number.parseInt(env.PERSIST_INTERVAL_MS ?? "5000", 10),
    /** Finished sessions are dropped this long after they end. */
    sessionRetentionMinutes: Number.parseInt(env.SESSION_RETENTION_MINUTES ?? "120", 10),
    /** Passcode for the admin panel. Change this for a real event. */
    adminCode: env.ADMIN_CODE ?? DEFAULT_ADMIN_CODE,
    /**
     * "file" keeps the original single-process in-memory store. "redis" makes
     * every instance use the shared Redis/Valkey session store.
     */
    sessionStore: String(env.SESSION_STORE ?? "file").trim().toLowerCase(),
    /** Required when SESSION_STORE=redis. */
    redisUrl: String(env.REDIS_URL ?? "").trim(),
    /** Namespace for every key and pub/sub channel this deployment owns. */
    redisKeyPrefix: String(env.REDIS_KEY_PREFIX ?? "leodis:").trim() || "leodis:",
    /** Stable identity for this process, used in logs and heartbeat keys. */
    instanceId,
  };
}
