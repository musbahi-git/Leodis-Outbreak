// Admin authentication: one shared passcode, exchanged for short-lived bearer tokens.
//
// The passcode lives only on the server. The browser sends it over HTTPS once and keeps the
// token, so the code itself is never shipped inside the client bundle. Failed attempts are
// throttled per caller to make guessing the passcode slow.

import { timingSafeEqual } from "node:crypto";
import { createToken, hashToken } from "./tokens.js";

const DEFAULT_TTL_MS = 2 * 60 * 60 * 1000;
const DEFAULT_MAX_FAILURES = 5;
const DEFAULT_FAILURE_WINDOW_MS = 60 * 1000;
export const MAX_CODE_LENGTH = 128;

export function hashesMatch(leftHex, rightHex) {
  const left = Buffer.from(leftHex, "hex");
  const right = Buffer.from(rightHex, "hex");
  if (left.length !== right.length || left.length === 0) {
    return false;
  }
  return timingSafeEqual(left, right);
}

export class AdminAuth {
  constructor({
    code,
    now = Date.now,
    ttlMs = DEFAULT_TTL_MS,
    maxFailures = DEFAULT_MAX_FAILURES,
    failureWindowMs = DEFAULT_FAILURE_WINDOW_MS,
  } = {}) {
    if (typeof code !== "string" || code.length === 0) {
      throw new Error("AdminAuth needs a non-empty code.");
    }
    this.codeHash = hashToken(code);
    this.now = now;
    this.ttlMs = ttlMs;
    this.maxFailures = maxFailures;
    this.failureWindowMs = failureWindowMs;
    // Only token hashes are kept: a stolen heap dump cannot be replayed as an admin session.
    this.tokens = new Map();
    this.failures = new Map();
  }

  /**
   * Checks a submitted passcode.
   * Returns `{ ok: true, token, expiresInSeconds }` or `{ ok: false, reason }` where reason is
   * "invalid_code" or "rate_limited".
   */
  login(presentedCode, { now = this.now(), clientKey = "" } = {}) {
    if (this.isRateLimited(clientKey, now)) {
      return { ok: false, reason: "rate_limited" };
    }

    const presented = typeof presentedCode === "string" ? presentedCode : "";
    const matches =
      presented.length > 0 &&
      presented.length <= MAX_CODE_LENGTH &&
      hashesMatch(hashToken(presented), this.codeHash);

    if (!matches) {
      this.recordFailure(clientKey, now);
      return { ok: false, reason: "invalid_code" };
    }

    this.failures.delete(clientKey);
    const token = createToken();
    this.tokens.set(hashToken(token), now + this.ttlMs);
    this.prune(now);
    return { ok: true, token, expiresInSeconds: Math.round(this.ttlMs / 1000) };
  }

  /** True while a token is one this server issued and it has not expired. */
  authenticate(token, now = this.now()) {
    if (typeof token !== "string" || token.length === 0 || token.length > 256) {
      return false;
    }
    const expiresAt = this.tokens.get(hashToken(token));
    return typeof expiresAt === "number" && expiresAt > now;
  }

  isRateLimited(clientKey, now) {
    const entry = this.failures.get(clientKey);
    if (!entry) {
      return false;
    }
    if (entry.resetAt <= now) {
      this.failures.delete(clientKey);
      return false;
    }
    return entry.count >= this.maxFailures;
  }

  recordFailure(clientKey, now) {
    const entry = this.failures.get(clientKey);
    if (!entry || entry.resetAt <= now) {
      this.failures.set(clientKey, { count: 1, resetAt: now + this.failureWindowMs });
      return;
    }
    entry.count += 1;
  }

  prune(now) {
    for (const [hash, expiresAt] of this.tokens) {
      if (expiresAt <= now) {
        this.tokens.delete(hash);
      }
    }
    for (const [key, entry] of this.failures) {
      if (entry.resetAt <= now) {
        this.failures.delete(key);
      }
    }
  }
}
