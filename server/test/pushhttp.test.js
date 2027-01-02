// End-to-end push: a real session over HTTP, a browser-shaped subscription, a hunter closing in,
// and a delivery the test decrypts exactly as a phone would. Nothing here is stubbed except the
// push service itself, which is replaced by a function so the test can read the request.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { createHandler } from "../src/http.js";
import { SessionStore } from "../src/store.js";
import { generateVapidKeys } from "../src/webpush.js";
import { browserSubscription, decryptAsBrowser } from "./support/pushclient.js";

let server;
let baseUrl;
let store;
let tickTimer;
let vapid;
let pushed;

before(async () => {
  store = new SessionStore();
  vapid = generateVapidKeys();
  pushed = [];
  server = createServer(
    createHandler({
      store,
      push: {
        vapid,
        subject: "mailto:test@example.test",
        fetchImpl: async (url, init) => {
          pushed.push({ url, init });
          return { status: 201 };
        },
      },
    })
  );
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  tickTimer = setInterval(() => store.tickAll(Date.now()), 100);
});

after(async () => {
  clearInterval(tickTimer);
  await new Promise((resolve) => server.close(resolve));
});

async function api(path, { method = "GET", body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(baseUrl + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, json, text };
}

async function waitFor(check, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("timed out waiting for a push delivery");
}

/** Creates a started session and works out which of the two players is the hunter. */
async function startedHunt() {
  const created = await api("/v1/sessions", { method: "POST", body: {} });
  assert.equal(created.status, 201, created.text);
  const { code, organiserToken } = created.json;

  const one = await api(`/v1/sessions/${code}/join`, { method: "POST", body: { name: "Ahmad" } });
  const two = await api(`/v1/sessions/${code}/join`, { method: "POST", body: { name: "Sara" } });
  assert.equal(one.status, 201, one.text);
  assert.equal(two.status, 201, two.text);

  const started = await api(`/v1/sessions/${code}/start`, {
    method: "POST",
    body: {},
    token: organiserToken,
  });
  assert.equal(started.status, 200, started.text);

  const players = [];
  for (const joined of [one, two]) {
    const synced = await api("/v1/sync", {
      method: "POST",
      body: { code, lastSeq: 0 },
      token: joined.json.playerToken,
    });
    assert.equal(synced.status, 200, synced.text);
    players.push({
      id: joined.json.playerId,
      token: joined.json.playerToken,
      role: synced.json.snapshot.you.role,
      area: synced.json.snapshot.area,
    });
  }

  const hunter = players.find((player) => player.role === "hunter");
  const runner = players.find((player) => player.role === "runner");
  assert.ok(hunter && runner, "a two-player hunt has one hunter and one runner");
  return { code, hunter, runner };
}

const north = (area, metres) => ({
  lat: area.centerLat + metres / 111320,
  lon: area.centerLon,
});

test("the server publishes the key a browser needs to subscribe", async () => {
  const key = await api("/v1/push/key");
  assert.equal(key.status, 200, key.text);
  assert.equal(key.json.enabled, true);
  assert.equal(key.json.publicKey, vapid.publicKey);
  assert.equal(key.json.subject, "mailto:test@example.test");
});

test("a real subscription receives an encrypted warning when a hunter closes in", async () => {
  pushed.length = 0;
  const { code, hunter, runner } = await startedHunt();
  const { ua, auth, subscription } = browserSubscription();

  const subscribed = await api("/v1/push/subscribe", {
    method: "POST",
    token: runner.token,
    body: { code, subscription },
  });
  assert.equal(subscribed.status, 200, subscribed.text);
  assert.equal(subscribed.json.subscribed, true);

  const hunterFix = await api("/v1/sync", {
    method: "POST",
    token: hunter.token,
    body: { code, position: { ...north(runner.area, 0), accuracy: 5 } },
  });
  assert.equal(hunterFix.status, 200, hunterFix.text);

  const runnerFix = await api("/v1/sync", {
    method: "POST",
    token: runner.token,
    body: { code, position: { ...north(runner.area, 40), accuracy: 5 } },
  });
  assert.equal(runnerFix.status, 200, runnerFix.text);
  assert.equal(runnerFix.json.snapshot.alert.hunterNear, true);
  assert.equal(runnerFix.json.snapshot.alert.issuedCount, 1);

  const delivery = await waitFor(() => (pushed.length > 0 ? pushed[0] : null));
  assert.equal(delivery.url, subscription.endpoint);
  assert.equal(delivery.init.headers["Content-Encoding"], "aes128gcm");
  assert.ok(delivery.init.headers.Authorization.startsWith("vapid t="));

  const { text } = decryptAsBrowser(delivery.init.body, ua, auth);
  const payload = JSON.parse(text);
  assert.equal(payload.title, "A zombie is nearby!");
  assert.equal(payload.type, "hunter-near");
  assert.match(payload.body, /^[A-Za-z]+ is 40 m away\.$/);
});

test("a subscription with unusable keys is refused", async () => {
  const created = await api("/v1/sessions", { method: "POST", body: {} });
  const code = created.json.code;
  const joined = await api(`/v1/sessions/${code}/join`, {
    method: "POST",
    body: { name: "Ahmad" },
  });

  const bad = await api("/v1/push/subscribe", {
    method: "POST",
    token: joined.json.playerToken,
    body: { code, subscription: { endpoint: "https://push.example.test/x", keys: { p256dh: "nope", auth: "nope" } } },
  });
  assert.equal(bad.status, 400, bad.text);
  assert.equal(bad.json.error.code, "invalid_subscription");

  const missing = await api("/v1/push/subscribe", {
    method: "POST",
    token: joined.json.playerToken,
    body: { code },
  });
  assert.equal(missing.status, 400, missing.text);
});

test("a player can turn alerts off again", async () => {
  const created = await api("/v1/sessions", { method: "POST", body: {} });
  const code = created.json.code;
  const joined = await api(`/v1/sessions/${code}/join`, {
    method: "POST",
    body: { name: "Ahmad" },
  });
  const { subscription } = browserSubscription();

  const on = await api("/v1/push/subscribe", {
    method: "POST",
    token: joined.json.playerToken,
    body: { code, subscription },
  });
  assert.equal(on.status, 200, on.text);

  const off = await api("/v1/push/unsubscribe", {
    method: "POST",
    token: joined.json.playerToken,
    body: { code },
  });
  assert.equal(off.status, 200, off.text);
  assert.equal(off.json.subscribed, false);
});

test("push subscriptions require a player token for that session", async () => {
  const created = await api("/v1/sessions", { method: "POST", body: {} });
  const code = created.json.code;
  const { subscription } = browserSubscription();

  const subscribe = await api("/v1/push/subscribe", {
    method: "POST",
    token: "not-a-player",
    body: { code, subscription },
  });
  assert.equal(subscribe.status, 401, subscribe.text);
  assert.equal(subscribe.json.error.code, "invalid_token");

  const unsubscribe = await api("/v1/push/unsubscribe", {
    method: "POST",
    token: "not-a-player",
    body: { code },
  });
  assert.equal(unsubscribe.status, 401, unsubscribe.text);
  assert.equal(unsubscribe.json.error.code, "invalid_token");
});
