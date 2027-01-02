import assert from "node:assert/strict";
import { test } from "node:test";
import { loadVapidKeys, publicKeyFor } from "../src/pushkeys.js";
import { generateVapidKeys } from "../src/webpush.js";

function logCollector() {
  const entries = [];
  return {
    entries,
    log(level, message) {
      entries.push({ level, message });
    },
  };
}

test("a valid VAPID key pair is loaded from the environment", () => {
  const keys = generateVapidKeys();
  const collector = logCollector();
  const result = loadVapidKeys({
    env: {
      VAPID_PRIVATE_KEY: keys.privateKey,
      VAPID_PUBLIC_KEY: keys.publicKey,
      VAPID_SUBJECT: "mailto:test@example.com",
    },
    log: collector.log,
  });
  assert.equal(result.source, "env");
  assert.equal(result.vapid.privateKey, keys.privateKey);
  assert.equal(result.vapid.publicKey, keys.publicKey);
  assert.equal(result.subject, "mailto:test@example.com");
  assert.equal(publicKeyFor(keys.privateKey), keys.publicKey);
  assert.deepEqual(collector.entries, []);
});

test("a missing public key is derived from the private key", () => {
  const keys = generateVapidKeys();
  const result = loadVapidKeys({
    env: { VAPID_PRIVATE_KEY: keys.privateKey },
  });
  assert.equal(result.vapid.publicKey, keys.publicKey);
  assert.equal(
    result.subject,
    "https://github.com/musbahi-git/Leodis-Outbreak"
  );
});

test("a mismatched public key is reported but the derived key is used outside shared mode", () => {
  const keys = generateVapidKeys();
  const collector = logCollector();
  const result = loadVapidKeys({
    env: {
      VAPID_PRIVATE_KEY: keys.privateKey,
      VAPID_PUBLIC_KEY: "not-the-public-key",
    },
    log: collector.log,
  });
  assert.equal(result.source, "env");
  assert.equal(result.vapid.publicKey, keys.publicKey);
  assert.equal(collector.entries.length, 1);
  assert.equal(collector.entries[0].level, "warn");
});

test("shared mode refuses missing, mismatched and malformed VAPID keys", () => {
  const keys = generateVapidKeys();
  const cases = [
    { VAPID_PRIVATE_KEY: "" },
    { VAPID_PRIVATE_KEY: keys.privateKey, VAPID_PUBLIC_KEY: "wrong" },
    { VAPID_PRIVATE_KEY: Buffer.alloc(31).toString("base64url") },
    { VAPID_PRIVATE_KEY: Buffer.alloc(32).toString("base64url") },
  ];
  for (const env of cases) {
    const collector = logCollector();
    const result = loadVapidKeys({ env, requireStable: true, log: collector.log });
    assert.equal(result.vapid, null);
    assert.equal(result.source, "invalid");
    assert.equal(collector.entries.length, 1);
    assert.equal(collector.entries[0].level, "error");
  }
});

test("single-instance mode can generate an ephemeral key when none is set", () => {
  const collector = logCollector();
  const result = loadVapidKeys({ env: {}, log: collector.log });
  assert.equal(result.source, "generated");
  assert.ok(result.vapid.privateKey);
  assert.ok(result.vapid.publicKey);
  assert.equal(collector.entries.length, 1);
  assert.equal(collector.entries[0].level, "warn");
});
