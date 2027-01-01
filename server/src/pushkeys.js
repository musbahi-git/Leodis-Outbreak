// Where the VAPID key pair comes from.
//
// A real event should set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY so the identity that signs
// push messages survives a restart. With nothing set the server still works: it generates a
// key for this process, which is enough for a single free instance where sessions are in
// memory anyway, and logs that subscribers must re-subscribe after a restart.

import { createECDH } from "node:crypto";
import { generateVapidKeys } from "./webpush.js";

const DEFAULT_SUBJECT = "https://github.com/musbahi-git/Leodis-Outbreak";
const PRIVATE_KEY_BYTES = 32;

/** The public half of a raw P-256 private scalar, in the form browsers expect. */
export function publicKeyFor(privateKeyB64) {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from(privateKeyB64, "base64url"));
  return ecdh.getPublicKey().toString("base64url");
}

export function loadVapidKeys({ env = process.env, log = () => {} } = {}) {
  const privateKey = String(env.VAPID_PRIVATE_KEY ?? "").trim();
  const configuredPublic = String(env.VAPID_PUBLIC_KEY ?? "").trim();
  const subject = String(env.VAPID_SUBJECT ?? "").trim() || DEFAULT_SUBJECT;

  if (!privateKey) {
    const generated = generateVapidKeys();
    log(
      "warn",
      "No VAPID key is configured, so push alerts are signed with a key generated for this process. Set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY to keep subscriptions valid across restarts."
    );
    return { vapid: generated, subject, source: "generated" };
  }

  const privateBytes = Buffer.from(privateKey, "base64url");
  if (privateBytes.length !== PRIVATE_KEY_BYTES) {
    log("error", "VAPID_PRIVATE_KEY is not a 32-byte base64url P-256 scalar; push alerts are off.");
    return { vapid: null, subject, source: "invalid" };
  }

  const derivedPublic = publicKeyFor(privateKey);
  if (configuredPublic && configuredPublic !== derivedPublic) {
    log(
      "warn",
      "VAPID_PUBLIC_KEY does not match VAPID_PRIVATE_KEY; using the public key derived from the private key."
    );
  }

  return { vapid: { publicKey: derivedPublic, privateKey }, subject, source: "env" };
}
