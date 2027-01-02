import assert from "node:assert/strict";
import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  hkdfSync,
  randomBytes,
  verify,
} from "node:crypto";
import test from "node:test";
import { browserSubscription, decryptAsBrowser } from "./support/pushclient.js";
import {
  PushSubscriptionError,
  encryptPushPayload,
  generateVapidKeys,
  proximityPushPayload,
  sendWebPush,
  subscriptionKey,
  validateSubscription,
  vapidToken,
} from "../src/webpush.js";

const b64url = (buffer) => Buffer.from(buffer).toString("base64url");
const fromB64url = (text) => Buffer.from(String(text), "base64url");

test("a push payload decrypts to exactly what was sent", async () => {
  const { ua, auth, subscription } = browserSubscription();
  let captured = null;
  const result = await sendWebPush(
    subscription,
    JSON.stringify({ title: "A zombie is nearby!" }),
    {
      vapid: generateVapidKeys(),
      fetchImpl: async (url, init) => {
        captured = { url, init };
        return { status: 201 };
      },
    }
  );

  assert.equal(result.ok, true);
  assert.equal(captured.url, subscription.endpoint);
  assert.equal(captured.init.headers["Content-Encoding"], "aes128gcm");
  assert.equal(captured.init.headers.TTL, "300");
  assert.equal(captured.init.headers.Urgency, "high");
  assert.ok(captured.init.headers.Authorization.startsWith("vapid t="));

  const { text, recordSize } = decryptAsBrowser(captured.init.body, ua, auth);
  assert.equal(text, JSON.stringify({ title: "A zombie is nearby!" }));
  assert.ok(recordSize >= 4096);
});

test("the VAPID token is a signed ES256 JWT for the endpoint origin", () => {
  const keys = generateVapidKeys();
  const endpoint = "https://push.example.test/send/abc123";
  const token = vapidToken({
    endpoint,
    keys,
    subject: "mailto:alerts@example.test",
    now: Date.UTC(2027, 0, 1, 12, 0, 0),
  });

  const [header, claims, signature] = token.split(".");
  assert.deepEqual(JSON.parse(fromB64url(header).toString("utf8")), {
    typ: "JWT",
    alg: "ES256",
  });
  const parsed = JSON.parse(fromB64url(claims).toString("utf8"));
  assert.equal(parsed.aud, "https://push.example.test");
  assert.equal(parsed.sub, "mailto:alerts@example.test");
  assert.equal(parsed.exp, Math.floor(Date.UTC(2027, 0, 1, 12, 0, 0) / 1000) + 12 * 60 * 60);

  const point = fromB64url(keys.publicKey);
  const publicKey = createPublicKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      x: b64url(point.subarray(1, 33)),
      y: b64url(point.subarray(33, 65)),
    },
  });
  const ok = verify(
    "sha256",
    Buffer.from(`${header}.${claims}`),
    { key: publicKey, dsaEncoding: "ieee-p1363" },
    fromB64url(signature)
  );
  assert.equal(ok, true);
});

test("only browser-shaped subscriptions are accepted", () => {
  const { subscription } = browserSubscription();
  assert.deepEqual(validateSubscription(subscription).endpoint, subscription.endpoint);

  assert.throws(() => validateSubscription(null), PushSubscriptionError);
  assert.throws(
    () => validateSubscription({ ...subscription, endpoint: "http://push.example.test/x" }),
    /HTTPS/
  );
  assert.throws(
    () => validateSubscription({ ...subscription, endpoint: "definitely not a url" }),
    /not a URL/
  );
  assert.throws(
    () => validateSubscription({ endpoint: subscription.endpoint, keys: { p256dh: "abc", auth: "x" } }),
    /public key/
  );
  assert.throws(
    () =>
      validateSubscription({
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.keys.p256dh, auth: "short" },
      }),
    /auth secret/
  );
});

test("push crypto rejects keys, lengths and payloads outside the standards", () => {
  const { subscription } = browserSubscription();
  assert.throws(
    () =>
      vapidToken({
        endpoint: "https://push.example.test/send/abc123",
        keys: { privateKey: b64url(Buffer.alloc(31)) },
        subject: "mailto:alerts@example.test",
      }),
    /32 bytes/
  );
  assert.throws(() => validateSubscription({ endpoint: "https://x" }), /length/);
  assert.throws(
    () => validateSubscription({ endpoint: `https://${"a".repeat(1100)}` }),
    /length/
  );
  assert.throws(() => encryptPushPayload("x".repeat(2049), subscription), /too large/);
  assert.throws(
    () => encryptPushPayload("hi", subscription, { salt: b64url(Buffer.alloc(8)) }),
    /16 bytes/
  );
  assert.equal(subscriptionKey({ endpoint: "https://push.example.test/x" }), "https://push.example.test/x|");
});

test("a supplied ephemeral key and salt produce a decryptable record", () => {
  const { ua, auth, subscription } = browserSubscription();
  const ephemeral = createECDH("prime256v1");
  ephemeral.generateKeys();
  const body = encryptPushPayload("explicit", subscription, {
    salt: b64url(randomBytes(16)),
    ephemeral: {
      privateKey: b64url(ephemeral.getPrivateKey()),
      publicKey: b64url(ephemeral.getPublicKey()),
    },
  });
  assert.equal(decryptAsBrowser(body, ua, auth).text, "explicit");
});

test("a retired subscription is reported as gone, not as a crash", async () => {
  const { subscription } = browserSubscription();
  const gone = await sendWebPush(subscription, "hello", {
    vapid: generateVapidKeys(),
    fetchImpl: async () => ({ status: 410 }),
  });
  assert.deepEqual(gone, { ok: false, status: 410, gone: true });

  const broken = await sendWebPush(subscription, "hello", {
    vapid: generateVapidKeys(),
    fetchImpl: async () => {
      throw new Error("network down");
    },
  });
  assert.equal(broken.ok, false);
  assert.equal(broken.gone, false);
  assert.match(broken.error, /network down/);
});

test("the proximity notification says what the brief asks for", () => {
  const payload = JSON.parse(
    proximityPushPayload({ playerName: "Ahmad", hunterName: "Sara", distanceMetres: 41.6 })
  );
  assert.equal(payload.title, "A zombie is nearby!");
  assert.equal(payload.body, "Sara is 42 m away.");
  assert.equal(payload.tag, "leodis-hunter-near");
  assert.equal(payload.url, "/play");
  assert.equal(payload.distanceMetres, 42);

  const nameless = JSON.parse(proximityPushPayload({ distanceMetres: 10 }));
  assert.equal(nameless.body, "A zombie is 10 m away.");
});
