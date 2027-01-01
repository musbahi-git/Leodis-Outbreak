// Test support: a browser's half of Web Push, so tests can check what a phone would receive.
//
// The subscription is built exactly as a browser builds one, keeping the private key here, and
// the decryption follows RFC 8291 in the same order the browser does.

import {
  createDecipheriv,
  createECDH,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import assert from "node:assert/strict";

const b64url = (buffer) => Buffer.from(buffer).toString("base64url");

export function browserSubscription(endpoint = "https://push.example.test/send/abc123") {
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const auth = randomBytes(16);
  return {
    ua,
    auth,
    subscription: {
      endpoint,
      keys: { p256dh: b64url(ua.getPublicKey()), auth: b64url(auth) },
    },
  };
}

export function decryptAsBrowser(body, ua, authSecret) {
  const salt = body.subarray(0, 16);
  const recordSize = body.readUInt32BE(16);
  const idLength = body.readUInt8(20);
  const ephemeralPublic = body.subarray(21, 21 + idLength);
  const ciphertext = body.subarray(21 + idLength, body.length - 16);
  const tag = body.subarray(body.length - 16);

  const uaPublic = ua.getPublicKey();
  const sharedSecret = ua.computeSecret(ephemeralPublic);
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\u0000", "utf8"),
    uaPublic,
    ephemeralPublic,
  ]);
  const inputKey = Buffer.from(hkdfSync("sha256", sharedSecret, authSecret, keyInfo, 32));
  const contentKey = Buffer.from(
    hkdfSync(
      "sha256",
      inputKey,
      salt,
      Buffer.from("Content-Encoding: aes128gcm\u0000", "utf8"),
      16
    )
  );
  const nonce = Buffer.from(
    hkdfSync(
      "sha256",
      inputKey,
      salt,
      Buffer.from("Content-Encoding: nonce\u0000", "utf8"),
      12
    )
  );

  const decipher = createDecipheriv("aes-128-gcm", contentKey, nonce);
  decipher.setAuthTag(tag);
  const record = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  assert.equal(record[record.length - 1], 0x02, "the last record is marked as final");
  return { text: record.subarray(0, record.length - 1).toString("utf8"), recordSize };
}
