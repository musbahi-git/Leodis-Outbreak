// Redis/Valkey-backed authoritative session store.
//
// Every session lives in one checksummed JSON document under a deployment
// prefix. A per-session lock plus a compare-and-set Lua script serialises
// mutations across instances, while a sequence key and pub/sub channel wake
// long polls without making heartbeats look like game events.
//
// Redis is authoritative. If it cannot be reached this store throws a 503;
// it never falls back to a process-local copy that another instance cannot see.

import { createHash } from "node:crypto";
import Redis from "ioredis";
import { MAX_SESSIONS } from "./config.js";
import { Session, SessionError } from "./session.js";
import { createSessionCode, createToken } from "./tokens.js";

const STATE_VERSION = 1;
const DEFAULT_STATE_TTL_SECONDS = 24 * 60 * 60;
const DEFAULT_LOCK_TTL_MS = 5000;
const DEFAULT_LOCK_WAIT_MS = 2000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_TICK_LEASE_MS = 1500;
const DEFAULT_SWEEP_LEASE_MS = 60000;
const DEFAULT_TICK_INTERVAL_MS = 500;
const MAX_TICK_BATCH = 100;
const MAX_CODE_ATTEMPTS = 20;

const CREATE_SCRIPT = `
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then
  return 0
end
if redis.call('EXISTS', KEYS[2]) == 1 then
  return -1
end
redis.call('SET', KEYS[2], ARGV[1], 'EX', ARGV[2])
redis.call('SET', KEYS[3], '1', 'EX', ARGV[2])
redis.call('SET', KEYS[4], '0', 'EX', ARGV[2])
redis.call('ZADD', KEYS[1], ARGV[4], ARGV[5])
return 1
`;

const CAS_SCRIPT = `
local current = redis.call('GET', KEYS[2])
if not current or current ~= ARGV[1] then
  return 0
end
redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[4])
redis.call('SET', KEYS[2], ARGV[3], 'EX', ARGV[4])
redis.call('SET', KEYS[3], ARGV[5], 'EX', ARGV[4])
if tonumber(ARGV[5]) > tonumber(ARGV[6]) then
  redis.call('PUBLISH', KEYS[4], ARGV[5])
end
return 1
`;

const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

const DELETE_SCRIPT = `
redis.call('DEL', KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5])
redis.call('ZREM', KEYS[6], ARGV[1])
return 1
`;

const FAILURE_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return count
`;

export function checksumOf(payload) {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export function encodeState(session, now) {
  const payload = {
    savedAt: new Date(now).toISOString(),
    session: session.toJSON(),
  };
  return JSON.stringify({ version: STATE_VERSION, checksum: checksumOf(payload), payload });
}

export function decodeState(raw, expectedCode) {
  let envelope;
  try {
    envelope = JSON.parse(raw);
  } catch {
    throw new SessionError(503, "state_corrupt", "The shared session state is not valid JSON.");
  }
  if (
    !envelope ||
    typeof envelope !== "object" ||
    envelope.version !== STATE_VERSION ||
    typeof envelope.checksum !== "string" ||
    !envelope.payload ||
    typeof envelope.payload !== "object"
  ) {
    throw new SessionError(503, "state_corrupt", "The shared session state envelope is invalid.");
  }
  if (checksumOf(envelope.payload) !== envelope.checksum) {
    throw new SessionError(503, "state_corrupt", "The shared session state checksum does not match.");
  }
  let session;
  try {
    session = Session.fromJSON(envelope.payload.session);
  } catch {
    throw new SessionError(503, "state_corrupt", "The shared session payload is invalid.");
  }
  if (session.code !== expectedCode) {
    throw new SessionError(503, "state_corrupt", "The shared session code does not match its key.");
  }
  return session;
}

export function redisRetryDelay(times) {
  return Math.min(times * 100, 2000);
}

function normalisePrefix(prefix) {
  const text = String(prefix ?? "leodis:").trim() || "leodis:";
  return text.endsWith(":") ? text : `${text}:`;
}

function normaliseCode(code) {
  return typeof code === "string" ? code.toUpperCase() : "";
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseInteger(raw) {
  if (raw === null || raw === undefined) {
    return null;
  }
  const value = Number.parseInt(String(raw), 10);
  return Number.isFinite(value) ? value : null;
}

/**
 * A real Redis client is used by the tests and the server. `client` and
 * `subscriber` injection points exist so a caller can share the admin
 * connection or run the store against an isolated test process.
 */
export class RedisSessionStore {
  constructor({
    url = process.env.REDIS_URL ?? "redis://127.0.0.1:6379",
    keyPrefix = "leodis:",
    now = Date.now,
    log = () => {},
    stateTtlSeconds = DEFAULT_STATE_TTL_SECONDS,
    lockTtlMs = DEFAULT_LOCK_TTL_MS,
    lockWaitMs = DEFAULT_LOCK_WAIT_MS,
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    tickLeaseMs = DEFAULT_TICK_LEASE_MS,
    sweepLeaseMs = DEFAULT_SWEEP_LEASE_MS,
    tickIntervalMs = DEFAULT_TICK_INTERVAL_MS,
    maxSessions = MAX_SESSIONS,
    client,
    subscriber,
  } = {}) {
    this.url = url;
    this.keyPrefix = normalisePrefix(keyPrefix);
    this.now = now;
    this.log = log;
    this.stateTtlSeconds = stateTtlSeconds;
    this.lockTtlMs = lockTtlMs;
    this.lockWaitMs = lockWaitMs;
    this.maxAttempts = maxAttempts;
    this.tickLeaseMs = tickLeaseMs;
    this.sweepLeaseMs = sweepLeaseMs;
    this.tickIntervalMs = tickIntervalMs;
    this.maxSessions = maxSessions;
    this.shared = true;
    this.connected = false;
    this.subscriptions = new Map();

    const options = {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
      retryStrategy: redisRetryDelay,
    };
    this.redis = client ?? new Redis(url, options);
    this.subscriber =
      subscriber ?? new Redis(url, { ...options, maxRetriesPerRequest: null });
    this.redis.on?.("error", (error) => {
      this.log("warn", "Redis command connection error", { error: String(error) });
    });
    this.subscriber.on?.("error", (error) => {
      this.log("warn", "Redis subscriber connection error", { error: String(error) });
    });
    this.subscriber.on?.("message", (channel, message) => {
      const handlers = this.subscriptions.get(channel);
      if (!handlers) {
        return;
      }
      for (const handler of [...handlers]) {
        handler(message);
      }
    });
  }

  get activeKey() {
    return `${this.keyPrefix}sessions:active`;
  }

  key(code, part) {
    return `${this.keyPrefix}session:${normaliseCode(code)}:${part}`;
  }

  channel(code) {
    return `${this.keyPrefix}session:${normaliseCode(code)}:changed`;
  }

  async connect() {
    if (this.connected) {
      return;
    }
    try {
      if (this.redis.status === "wait" || this.redis.status === "end") {
        await this.redis.connect();
      }
      if (this.subscriber.status === "wait" || this.subscriber.status === "end") {
        await this.subscriber.connect();
      }
      await this.redis.ping();
      await this.subscriber.ping();
      this.connected = true;
    } catch (error) {
      throw this.storeError(error);
    }
  }

  async close() {
    this.connected = false;
    const results = await Promise.allSettled([
      this.redis.quit?.(),
      this.subscriber.quit?.(),
    ]);
    for (const result of results) {
      if (result.status === "rejected") {
        this.log("warn", "Redis connection did not close cleanly", {
          error: String(result.reason),
        });
      }
    }
  }

  async _redisCall(operation) {
    try {
      return await operation();
    } catch (error) {
      throw this.storeError(error);
    }
  }

  storeError(error) {
    if (error instanceof SessionError) {
      return error;
    }
    this.log("error", "Shared session store operation failed", { error: String(error) });
    return new SessionError(
      503,
      "store_unavailable",
      "The shared session store is unavailable. Try again."
    );
  }

  async _readRaw(code) {
    const upper = normaliseCode(code);
    const [raw, versionRaw, seqRaw] = await this._redisCall(() =>
      this.redis.mget(
        this.key(upper, "state"),
        this.key(upper, "version"),
        this.key(upper, "seq")
      )
    );
    if (raw === null || raw === undefined) {
      throw new SessionError(404, "session_not_found", "No session with that code.");
    }
    const session = decodeState(raw, upper);
    const version = parseInteger(versionRaw);
    const seq = parseInteger(seqRaw);
    if (version === null || seq === null || seq !== session.seq) {
      throw new SessionError(503, "state_corrupt", "The shared session version is invalid.");
    }
    return { session, version, seq, raw };
  }

  async read(code) {
    const { session } = await this._readRaw(code);
    return session;
  }

  async count() {
    return this._redisCall(() => this.redis.zcard(this.activeKey));
  }

  async summary(now = this.now()) {
    const codes = await this._redisCall(() => this.redis.zrange(this.activeKey, 0, -1));
    const sessions = [];
    for (const code of codes) {
      try {
        const session = await this.read(code);
        sessions.push({
          code: session.code,
          phase: session.phase,
          players: session.playerCount,
          elapsedSeconds: Math.round(session.elapsedSeconds(now)),
        });
      } catch (error) {
        if (error instanceof SessionError && error.statusCode === 404) {
          await this._redisCall(() => this.redis.zrem(this.activeKey, code));
          continue;
        }
        throw error;
      }
    }
    return sessions;
  }

  async create({ config, now = this.now() } = {}) {
    const organiserToken = createToken();
    for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
      const code = createSessionCode();
      const session = new Session({ code, now, config, organiserToken });
      const encoded = encodeState(session, now);
      const score = now + this.tickIntervalMs;
      const result = await this._redisCall(() =>
        this.redis.eval(
          CREATE_SCRIPT,
          4,
          this.activeKey,
          this.key(code, "state"),
          this.key(code, "version"),
          this.key(code, "seq"),
          encoded,
          this.stateTtlSeconds,
          this.maxSessions,
          score,
          code
        )
      );
      if (Number(result) === 1) {
        return { session, organiserToken };
      }
      if (Number(result) === 0) {
        throw new SessionError(503, "server_busy", "Too many sessions are open. Try later.");
      }
    }
    throw new SessionError(503, "no_codes", "Could not allocate a session code. Try again.");
  }

  async _acquireLock(lockKey, token) {
    const deadline = Date.now() + this.lockWaitMs;
    while (Date.now() <= deadline) {
      const result = await this._redisCall(() =>
        this.redis.set(lockKey, token, "PX", this.lockTtlMs, "NX")
      );
      if (result === "OK") {
        return;
      }
      await delay(10 + Math.floor(Math.random() * 30));
    }
    throw new SessionError(503, "session_busy", "That session is busy. Try again.");
  }

  async _release(lockKey, token) {
    try {
      await this._redisCall(() =>
        this.redis.eval(RELEASE_SCRIPT, 1, lockKey, token)
      );
    } catch (error) {
      this.log("warn", "Could not release session lock", {
        key: lockKey,
        error: String(error),
      });
    }
  }

  async _compareAndSet(code, expectedVersion, encoded, nextVersion, seq, oldSeq) {
    return this._redisCall(() =>
      this.redis.eval(
        CAS_SCRIPT,
        4,
        this.key(code, "state"),
        this.key(code, "version"),
        this.key(code, "seq"),
        this.channel(code),
        expectedVersion,
        encoded,
        nextVersion,
        this.stateTtlSeconds,
        seq,
        oldSeq
      )
    );
  }

  /**
   * Runs a mutation under a per-session lock and writes it only if the state
   * version has not changed. On contention the callback is replayed against a
   * freshly read session, so server-generated values such as role assignment
   * are recomputed rather than duplicated.
   */
  async mutate(code, fn) {
    const upper = normaliseCode(code);
    const lockKey = this.key(upper, "lock");
    const token = createToken();
    await this._acquireLock(lockKey, token);
    try {
      for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
        const snapshot = await this._readRaw(upper);
        const beforeJson = JSON.stringify(snapshot.session.toJSON());
        const oldSeq = snapshot.session.seq;
        const result = await fn(snapshot.session);
        const afterJson = JSON.stringify(snapshot.session.toJSON());
        if (afterJson === beforeJson) {
          return { session: snapshot.session, result };
        }
        const encoded = encodeState(snapshot.session, this.now());
        const applied = await this._compareAndSet(
          upper,
          snapshot.version,
          encoded,
          snapshot.version + 1,
          snapshot.session.seq,
          oldSeq
        );
        if (Number(applied) === 1) {
          return { session: snapshot.session, result };
        }
        this.log("debug", "Session compare-and-set contention", {
          code: upper,
          attempt: attempt + 1,
        });
      }
      throw new SessionError(503, "session_busy", "That session is busy. Try again.");
    } finally {
      await this._release(lockKey, token);
    }
  }

  async delete(code) {
    const upper = normaliseCode(code);
    const result = await this._redisCall(() =>
      this.redis.eval(
        DELETE_SCRIPT,
        6,
        this.key(upper, "state"),
        this.key(upper, "version"),
        this.key(upper, "seq"),
        this.key(upper, "lock"),
        this.key(upper, "tick"),
        this.activeKey,
        upper
      )
    );
    return Number(result) === 1;
  }

  async _readSeq(code) {
    const raw = await this._redisCall(() => this.redis.get(this.key(code, "seq")));
    if (raw === null || raw === undefined) {
      throw new SessionError(404, "session_not_found", "No session with that code.");
    }
    const seq = parseInteger(raw);
    if (seq === null) {
      throw new SessionError(503, "state_corrupt", "The shared session sequence is invalid.");
    }
    return seq;
  }

  async _subscribe(channel, handler) {
    let handlers = this.subscriptions.get(channel);
    if (!handlers) {
      handlers = new Set();
      this.subscriptions.set(channel, handlers);
      try {
        await this._redisCall(() => this.subscriber.subscribe(channel));
      } catch (error) {
        if (this.subscriptions.get(channel) === handlers && handlers.size === 0) {
          this.subscriptions.delete(channel);
        }
        throw error;
      }
    }
    handlers.add(handler);
    return () => {
      const current = this.subscriptions.get(channel);
      if (!current) {
        return;
      }
      current.delete(handler);
      if (current.size === 0) {
        this.subscriptions.delete(channel);
        void this._redisCall(() => this.subscriber.unsubscribe(channel)).catch((error) => {
          this.log("warn", "Could not unsubscribe from session channel", {
            channel,
            error: String(error),
          });
        });
      }
    };
  }

  /**
   * Waits for the sequence to move past `sinceSeq`. Pub/sub provides the fast
   * path; a one-second poll covers a missed message or a reconnect. A sequence
   * lower than the caller's means the caller must reset its view.
   */
  async waitForSeq(code, sinceSeq, timeoutMs = 0) {
    const upper = normaliseCode(code);
    const initial = await this._readSeq(upper);
    if (initial < sinceSeq) {
      return { reset: true };
    }
    if (initial > sinceSeq || timeoutMs <= 0) {
      return { reset: false };
    }

    const channel = this.channel(upper);
    let settled = false;
    let reset = false;
    let resolveWait;
    const wait = new Promise((resolve) => {
      resolveWait = resolve;
    });
    let timer;
    let poll = null;

    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      resolveWait();
    };

    const onMessage = (message) => {
      const seq = parseInteger(message);
      if (seq !== null && seq > sinceSeq) {
        finish();
      }
    };
    const removeHandler = await this._subscribe(channel, onMessage);
    poll = setInterval(() => {
      void this._readSeq(upper)
        .then((current) => {
          if (current < sinceSeq) {
            reset = true;
            finish();
          } else if (current > sinceSeq) {
            finish();
          }
        })
        .catch(() => finish());
    }, 1000);
    timer = setTimeout(finish, Math.max(0, timeoutMs));

    try {
      await wait;
      return { reset };
    } finally {
      clearTimeout(timer);
      clearInterval(poll);
      removeHandler();
    }
  }

  async _acquireLease(key, ttlMs, token) {
    const result = await this._redisCall(() =>
      this.redis.set(key, token, "PX", ttlMs, "NX")
    );
    return result === "OK";
  }

  /**
   * Ticks only sessions whose active-set score is due. A short lease makes one
   * instance the logical ticker for a session at a time; a late duplicate tick
   * is harmless because session.tick is time-based.
   */
  async tickDue(now = this.now()) {
    const codes = await this._redisCall(() =>
      this.redis.zrangebyscore(this.activeKey, "-inf", now, "LIMIT", 0, MAX_TICK_BATCH)
    );
    for (const code of codes) {
      const tickKey = this.key(code, "tick");
      const token = createToken();
      const leased = await this._acquireLease(tickKey, this.tickLeaseMs, token);
      if (!leased) {
        continue;
      }
      try {
        await this.mutate(code, (session) => {
          session.tick(now);
        });
        await this._redisCall(() =>
          this.redis.zadd(this.activeKey, now + this.tickIntervalMs, code)
        );
      } catch (error) {
        if (error instanceof SessionError && error.statusCode === 404) {
          await this._redisCall(() => this.redis.zrem(this.activeKey, code));
          continue;
        }
        throw error;
      } finally {
        await this._release(tickKey, token);
      }
    }
  }

  /** Drops finished and abandoned sessions. The lease keeps sweeps singular. */
  async sweep({
    now = this.now(),
    retentionMinutes = 120,
    emptyLobbyMinutes = 180,
  } = {}) {
    const leaseKey = `${this.keyPrefix}sweep:lease`;
    const token = createToken();
    const leased = await this._acquireLease(leaseKey, this.sweepLeaseMs, token);
    if (!leased) {
      return 0;
    }
    const finishedCutoff = now - retentionMinutes * 60 * 1000;
    const lobbyCutoff = now - emptyLobbyMinutes * 60 * 1000;
    let removed = 0;
    try {
      const codes = await this._redisCall(() => this.redis.zrange(this.activeKey, 0, -1));
      for (const code of codes) {
        // Never delete underneath a live mutation or a rematch. A busy session is
        // simply left for the next sweep.
        const lockKey = this.key(code, "lock");
        const lockToken = createToken();
        const locked = await this._acquireLease(lockKey, this.lockTtlMs, lockToken);
        if (!locked) {
          continue;
        }
        try {
          let session;
          try {
            session = await this.read(code);
          } catch (error) {
            if (error instanceof SessionError && error.statusCode === 404) {
              await this._redisCall(() => this.redis.zrem(this.activeKey, code));
              continue;
            }
            throw error;
          }
          const finished =
            session.phase === "ended" && (session.endedAt || session.updatedAt) < finishedCutoff;
          const abandoned =
            session.phase === "lobby" &&
            session.playerCount === 0 &&
            session.createdAt < lobbyCutoff;
          if (finished || abandoned) {
            await this.delete(code);
            removed += 1;
          }
        } finally {
          await this._release(lockKey, lockToken);
        }
      }
      return removed;
    } finally {
      await this._release(leaseKey, token);
    }
  }

  /**
   * A heartbeat is useful to an operator and costs one short key. It is not a
   * session sequence change, so it never wakes a long poll.
   */
  async recordHeartbeat(instanceId) {
    if (!instanceId) {
      return;
    }
    await this._redisCall(() =>
      this.redis.set(
        `${this.keyPrefix}instance:${instanceId}:heartbeat`,
        new Date(this.now()).toISOString(),
        "EX",
        30
      )
    );
  }
}

/** Used by RedisAdminAuth; kept here so both store paths share the same script. */
export { FAILURE_SCRIPT };
