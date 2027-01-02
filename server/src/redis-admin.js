// Shared admin tokens and login throttling for multi-instance deployments.
//
// AdminAuth keeps both maps in one process. That is correct for the original
// single instance, but a token issued by one instance must work on every other
// instance behind the load balancer, and a failed guess must count against the
// caller everywhere. Both are therefore stored in Redis under the deployment
// prefix.

import { MAX_CODE_LENGTH, hashesMatch } from "./admin.js";
import { SessionError } from "./session.js";
import { createToken, hashToken } from "./tokens.js";

const DEFAULT_TTL_MS = 2 * 60 * 60 * 1000;
const DEFAULT_MAX_FAILURES = 5;
const DEFAULT_FAILURE_WINDOW_MS = 60 * 1000;

const FAILURE_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return count
`;

function normalisePrefix(prefix) {
  const text = String(prefix ?? "leodis:").trim() || "leodis:";
  return text.endsWith(":") ? text : `${text}:`;
}

export class RedisAdminAuth {
  constructor({
    redis,
    keyPrefix = "leodis:",
    code,
    now = Date.now,
    ttlMs = DEFAULT_TTL_MS,
    maxFailures = DEFAULT_MAX_FAILURES,
    failureWindowMs = DEFAULT_FAILURE_WINDOW_MS,
    log = () => {},
  } = {}) {
    if (!redis) {
      throw new Error("RedisAdminAuth needs a Redis client.");
    }
    if (typeof code !== "string" || code.length === 0) {
      throw new Error("RedisAdminAuth needs a non-empty code.");
    }
    this.redis = redis;
    this.keyPrefix = normalisePrefix(keyPrefix);
    this.codeHash = hashToken(code);
    this.now = now;
    this.ttlMs = ttlMs;
    this.maxFailures = maxFailures;
    this.failureWindowMs = failureWindowMs;
    this.log = log;
  }

  tokenKey(token) {
    return `${this.keyPrefix}admin:token:${hashToken(token)}`;
  }

  failureKey(clientKey) {
    return `${this.keyPrefix}admin:login:${hashToken(clientKey)}`;
  }

  async login(presentedCode, { now = this.now(), clientKey = "" } = {}) {
    try {
      if (await this.isRateLimited(clientKey, now)) {
        return { ok: false, reason: "rate_limited" };
      }

      const presented = typeof presentedCode === "string" ? presentedCode : "";
      const matches =
        presented.length > 0 &&
        presented.length <= MAX_CODE_LENGTH &&
        hashesMatch(hashToken(presented), this.codeHash);

      if (!matches) {
        await this.recordFailure(clientKey, now);
        return { ok: false, reason: "invalid_code" };
      }

      await this.redis.del(this.failureKey(clientKey));
      const token = createToken();
      const expiresAt = now + this.ttlMs;
      await this.redis.set(this.tokenKey(token), String(expiresAt), "PX", this.ttlMs);
      return { ok: true, token, expiresInSeconds: Math.round(this.ttlMs / 1000) };
    } catch (error) {
      throw this.storeError(error);
    }
  }

  async authenticate(token, now = this.now()) {
    if (typeof token !== "string" || token.length === 0 || token.length > 256) {
      return false;
    }
    try {
      const raw = await this.redis.get(this.tokenKey(token));
      if (raw === null || raw === undefined) {
        return false;
      }
      const expiresAt = Number.parseInt(String(raw), 10);
      return Number.isFinite(expiresAt) && expiresAt > now;
    } catch (error) {
      throw this.storeError(error);
    }
  }

  async isRateLimited(clientKey, now = this.now()) {
    try {
      const raw = await this.redis.get(this.failureKey(clientKey));
      if (raw === null || raw === undefined) {
        return false;
      }
      const count = Number.parseInt(String(raw), 10);
      return Number.isFinite(count) && count >= this.maxFailures;
    } catch (error) {
      throw this.storeError(error);
    }
  }

  async recordFailure(clientKey, now = this.now()) {
    try {
      await this.redis.eval(
        FAILURE_SCRIPT,
        1,
        this.failureKey(clientKey),
        this.failureWindowMs
      );
    } catch (error) {
      throw this.storeError(error);
    }
  }

  /** Tokens carry their own Redis TTL; there is no process map to prune. */
  prune() {}

  storeError(error) {
    if (error instanceof SessionError) {
      return error;
    }
    this.log("error", "Shared admin store operation failed", { error: String(error) });
    return new SessionError(
      503,
      "store_unavailable",
      "The shared session store is unavailable. Try again."
    );
  }
}
