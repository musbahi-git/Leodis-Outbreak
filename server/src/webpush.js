// Web Push, implemented against the standards the browsers actually follow, with no runtime
// dependency: VAPID (RFC 8292) to prove who is sending, and the aes128gcm content encoding
// (RFC 8291) to keep the payload private between here and the phone.
//
// The server only ever posts to an endpoint the browser gave it for a player who asked for
// alerts, and every delivery is a plain HTTPS request, so there is nothing to install and
// nothing to keep warm.

import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  randomBytes,
  sign,
} from "node:crypto";

const P256 = "prime256v1";
const RECORD_SIZE = 4096;
const PUBLIC_KEY_BYTES = 65;
const SALT_BYTES = 16;
const AUTH_SECRET_BYTES = 16;
const MAX_ENDPOINT_LENGTH = 1024;
const MAX_PAYLOAD_BYTES = 2048;

const b64url = (buffer) => Buffer.from(buffer).toString("base64url");
const fromB64url = (text) => Buffer.from(String(text ?? ""), "base64url");

/** Raised when a subscription could not have come from a real browser. */
export class PushSubscriptionError extends Error {}

/**
 * A fresh VAPID key pair, in the raw form browsers expect: an uncompressed P-256 point for the
 * public half and the 32-byte scalar for the private half.
 */
export function generateVapidKeys() {
  const ecdh = createECDH(P256);
  ecdh.generateKeys();
  return {
    publicKey: b64url(ecdh.getPublicKey()),
    privateKey: b64url(ecdh.getPrivateKey()),
  };
}

function vapidPrivateKey(privateKeyB64) {
  const d = fromB64url(privateKeyB64);
  if (d.length !== 32) {
    throw new PushSubscriptionError("The VAPID private key must be 32 bytes.");
  }
  const ecdh = createECDH(P256);
  ecdh.setPrivateKey(d);
  const publicPoint = ecdh.getPublicKey();
  return createPrivateKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      d: b64url(d),
      x: b64url(publicPoint.subarray(1, 33)),
      y: b64url(publicPoint.subarray(33, 65)),
    },
  });
}

/** The `aud` claim: a push endpoint's origin, which is what the push service checks. */
export function pushAudience(endpoint) {
  const url = new URL(endpoint);
  return url.origin;
}

/**
 * The signed VAPID token that authorises this server to post to that endpoint.
 * `subject` must be a mailto: or https: URL identifying the sender.
 */
export function vapidToken({ endpoint, keys, subject, now = Date.now(), lifetimeSeconds = 12 * 60 * 60 }) {
  const header = b64url(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claims = b64url(
    JSON.stringify({
      aud: pushAudience(endpoint),
      exp: Math.floor(now / 1000) + lifetimeSeconds,
      sub: subject,
    })
  );
  const signingInput = `${header}.${claims}`;
  const signature = sign("sha256", Buffer.from(signingInput), {
    key: vapidPrivateKey(keys.privateKey),
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${b64url(signature)}`;
}

/**
 * Checks a subscription is the shape a browser produces before it is stored. Nothing here can
 * prove the endpoint belongs to the player, so the endpoint is only ever used to deliver an
 * alert and never trusted for anything else.
 */
export function validateSubscription(raw) {
  if (!raw || typeof raw !== "object") {
    throw new PushSubscriptionError("Send a push subscription.");
  }
  const endpoint = typeof raw.endpoint === "string" ? raw.endpoint.trim() : "";
  if (endpoint.length < 12 || endpoint.length > MAX_ENDPOINT_LENGTH) {
    throw new PushSubscriptionError("That push endpoint is not a usable length.");
  }
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    throw new PushSubscriptionError("That push endpoint is not a URL.");
  }
  if (url.protocol !== "https:") {
    throw new PushSubscriptionError("Push endpoints must be HTTPS.");
  }
  const keys = raw.keys && typeof raw.keys === "object" ? raw.keys : {};
  const p256dh = fromB64url(keys.p256dh);
  const auth = fromB64url(keys.auth);
  if (p256dh.length !== PUBLIC_KEY_BYTES || p256dh[0] !== 0x04) {
    throw new PushSubscriptionError("That subscription has no usable public key.");
  }
  if (auth.length !== AUTH_SECRET_BYTES) {
    throw new PushSubscriptionError("That subscription has no usable auth secret.");
  }
  return {
    endpoint,
    keys: { p256dh: b64url(p256dh), auth: b64url(auth) },
  };
}

export function subscriptionKey(subscription) {
  return `${subscription.endpoint}|${subscription.keys?.p256dh ?? ""}`;
}

/**
 * Encrypts one push message with the aes128gcm content encoding. `salt` and `ephemeral` may be
 * supplied so a test can reproduce a message byte for byte; real sends generate both.
 */
export function encryptPushPayload(payload, subscription, { salt, ephemeral } = {}) {
  const plaintext = Buffer.from(String(payload ?? ""), "utf8");
  if (plaintext.length > MAX_PAYLOAD_BYTES) {
    throw new PushSubscriptionError("That push payload is too large.");
  }

  const uaPublic = fromB64url(subscription.keys.p256dh);
  const authSecret = fromB64url(subscription.keys.auth);

  const ecdh = createECDH(P256);
  if (ephemeral) {
    ecdh.setPrivateKey(fromB64url(ephemeral.privateKey));
  } else {
    ecdh.generateKeys();
  }
  const ephemeralPublic = ephemeral
    ? fromB64url(ephemeral.publicKey)
    : ecdh.getPublicKey();

  const sharedSecret = ecdh.computeSecret(uaPublic);
  const messageSalt = salt ? fromB64url(salt) : randomBytes(SALT_BYTES);
  if (messageSalt.length !== SALT_BYTES) {
    throw new PushSubscriptionError("A push salt must be 16 bytes.");
  }

  // RFC 8291 section 3.3: the key material is derived from the ECDH secret, both public keys
  // and the subscription's auth secret, then split into a content key and a nonce.
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\u0000", "utf8"),
    uaPublic,
    ephemeralPublic,
  ]);
  const inputKey = Buffer.from(
    hkdfSync("sha256", sharedSecret, authSecret, keyInfo, 32)
  );
  const contentKey = Buffer.from(
    hkdfSync(
      "sha256",
      inputKey,
      messageSalt,
      Buffer.from("Content-Encoding: aes128gcm\u0000", "utf8"),
      16
    )
  );
  const nonce = Buffer.from(
    hkdfSync(
      "sha256",
      inputKey,
      messageSalt,
      Buffer.from("Content-Encoding: nonce\u0000", "utf8"),
      12
    )
  );

  // The last record carries a 0x02 delimiter so the browser knows the message ends here.
  const record = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const cipher = createCipheriv("aes-128-gcm", contentKey, nonce);
  const ciphertext = Buffer.concat([cipher.update(record), cipher.final()]);
  const tag = cipher.getAuthTag();

  const header = Buffer.alloc(16 + 4 + 1);
  messageSalt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(ephemeralPublic.length, 20);

  return Buffer.concat([header, ephemeralPublic, ciphertext, tag]);
}

/**
 * Delivers one message. Resolves with `{ ok, status, gone }`; `gone` marks a subscription the
 * push service has retired (404/410), which the caller should forget. Network trouble is
 * reported, never thrown: a failed alert must not disturb a hunt.
 */
export async function sendWebPush(
  subscription,
  payload,
  {
    vapid,
    subject = "mailto:hello@leodis-outbreak.local",
    now = Date.now(),
    ttlSeconds = 300,
    fetchImpl = globalThis.fetch,
    timeoutMs = 5000,
  } = {}
) {
  const valid = validateSubscription(subscription);
  const body = encryptPushPayload(payload, valid);
  const token = vapidToken({ endpoint: valid.endpoint, keys: vapid, subject, now });

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer =
    controller && timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;
  try {
    const response = await fetchImpl(valid.endpoint, {
      method: "POST",
      headers: {
        Authorization: `vapid t=${token}, k=${vapid.publicKey}`,
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(Math.max(0, Math.floor(ttlSeconds))),
        Urgency: "high",
      },
      body,
      signal: controller ? controller.signal : undefined,
    });
    const status = Number(response?.status ?? 0);
    return { ok: status >= 200 && status < 300, status, gone: status === 404 || status === 410 };
  } catch (error) {
    return { ok: false, status: 0, gone: false, error: String(error?.message ?? error) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The JSON body a service worker receives, kept small because push services cap payloads. */
export function proximityPushPayload({ playerName, hunterName, distanceMetres }) {
  const metres = Math.max(0, Math.round(Number(distanceMetres) || 0));
  return JSON.stringify({
    type: "hunter-near",
    title: "A zombie is nearby!",
    body: `${hunterName || "A zombie"} is ${metres} m away.`,
    tag: "leodis-hunter-near",
    url: "/play",
    playerName: playerName || "",
    distanceMetres: metres,
  });
}

export const PUSH_LIMITS = Object.freeze({
  maxEndpointLength: MAX_ENDPOINT_LENGTH,
  maxPayloadBytes: MAX_PAYLOAD_BYTES,
});
