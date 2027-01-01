// Token generation and comparison. Tokens are bearer credentials, so only their hashes are
// stored: a stolen state file cannot be replayed against a live session.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const TOKEN_BYTES = 24;

/** Returns a 48-character hex token. */
export function createToken() {
  return randomBytes(TOKEN_BYTES).toString("hex");
}

export function hashToken(token) {
  return createHash("sha256").update(String(token), "utf8").digest("hex");
}

/** Constant-time comparison of a presented token against a stored hash. */
export function tokenMatches(presentedToken, storedHash) {
  if (typeof presentedToken !== "string" || typeof storedHash !== "string") {
    return false;
  }
  if (presentedToken.length === 0 || presentedToken.length > 256) {
    return false;
  }
  const presented = Buffer.from(hashToken(presentedToken), "hex");
  const stored = Buffer.from(storedHash, "hex");
  if (presented.length !== stored.length) {
    return false;
  }
  return timingSafeEqual(presented, stored);
}

/** Session codes avoid characters that are easy to misread aloud or on a phone keyboard. */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function createSessionCode(length = 6) {
  const bytes = randomBytes(length);
  let code = "";
  for (let i = 0; i < length; i++) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
}

export function isValidSessionCode(code) {
  if (typeof code !== "string" || code.length !== 6) {
    return false;
  }
  for (const character of code) {
    if (!CODE_ALPHABET.includes(character)) {
      return false;
    }
  }
  return true;
}

export function createPlayerId() {
  return randomBytes(9).toString("hex");
}
