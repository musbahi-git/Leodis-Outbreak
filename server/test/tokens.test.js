import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createPlayerId,
  createSessionCode,
  createToken,
  hashToken,
  isValidSessionCode,
  tokenMatches,
} from "../src/tokens.js";

test("tokens are random hex and only their hash is compared", () => {
  const first = createToken();
  const second = createToken();
  assert.match(first, /^[0-9a-f]{48}$/);
  assert.notEqual(first, second);
  assert.match(hashToken(first), /^[0-9a-f]{64}$/);
  assert.equal(tokenMatches(first, hashToken(first)), true);
  assert.equal(tokenMatches(second, hashToken(first)), false);
});

test("token comparison rejects malformed input without throwing", () => {
  assert.equal(tokenMatches(null, hashToken("token")), false);
  assert.equal(tokenMatches("token", null), false);
  assert.equal(tokenMatches("", hashToken("token")), false);
  assert.equal(tokenMatches("x".repeat(257), hashToken("token")), false);
  assert.equal(tokenMatches("token", "abc"), false);
  assert.equal(tokenMatches("token", "zz"), false);
});

test("session codes avoid ambiguous characters and are validated strictly", () => {
  const code = createSessionCode();
  assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(isValidSessionCode(code), true);
  assert.equal(isValidSessionCode(createSessionCode(8)), false);
  assert.equal(isValidSessionCode(null), false);
  assert.equal(isValidSessionCode("ABC"), false);
  assert.equal(isValidSessionCode("ABC10O"), false);
  assert.match(createPlayerId(), /^[0-9a-f]{18}$/);
});
