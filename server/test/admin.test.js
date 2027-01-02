// Tests for the admin panel's server contract: the passcode is checked on the server, admin
// routes need a real admin token, and a game created from the panel behaves like any other.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { AdminAuth, hashesMatch } from "../src/admin.js";
import { createHandler } from "../src/http.js";
import { SessionStore } from "../src/store.js";

let server;
let baseUrl;
let store;
let tickTimer;

before(async () => {
  store = new SessionStore();
  server = createServer(createHandler({ store }));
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
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  const response = await fetch(`${baseUrl}${path}`, {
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

async function adminLogin(code = "LETSGO") {
  return api("/v1/admin/login", { method: "POST", body: { code } });
}

test("the admin passcode is never shipped to the browser", async () => {
  for (const file of ["app.js", "core.js", "index.html"]) {
    const source = await readFile(new URL(`../public/${file}`, import.meta.url), "utf8");
    assert.ok(!source.includes("LETSGO"), `${file} must not contain the admin passcode`);
  }
  const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /\/v1\/admin\/login/, "the panel must ask the server to check the code");
});

test("a wrong admin code is rejected", async () => {
  const response = await adminLogin("NOT-THE-CODE");
  assert.equal(response.status, 401);
  assert.equal(response.json.error.code, "invalid_admin_code");
  assert.equal(response.json.adminToken, undefined);
});

test("the admin code unlocks the panel", async () => {
  const response = await adminLogin();
  assert.equal(response.status, 200, response.text);
  assert.equal(response.json.ok, true);
  assert.equal(typeof response.json.adminToken, "string");
  assert.ok(response.json.adminToken.length >= 32);
  assert.ok(response.json.expiresInSeconds > 0);
});

test("admin routes reject missing and player tokens", async () => {
  const missing = await api("/v1/admin/sessions");
  assert.equal(missing.status, 401);
  assert.equal(missing.json.error.code, "missing_token");

  const created = await api("/v1/sessions", { method: "POST", body: {} });
  const joined = await api(`/v1/sessions/${created.json.code}/join`, {
    method: "POST",
    body: { name: "Player" },
  });

  const asPlayer = await api("/v1/admin/sessions", { token: joined.json.playerToken });
  assert.equal(asPlayer.status, 401);
  assert.equal(asPlayer.json.error.code, "invalid_admin_token");
});

test("an admin can create a game and see it in the list", async () => {
  const login = await adminLogin();
  const token = login.json.adminToken;

  const created = await api("/v1/admin/sessions", { method: "POST", body: {}, token });
  assert.equal(created.status, 201, created.text);
  assert.match(created.json.code, /^[A-HJ-NP-Z2-9]{6}$/);

  const list = await api("/v1/admin/sessions", { token });
  assert.equal(list.status, 200);
  const found = list.json.sessions.find((session) => session.code === created.json.code);
  assert.ok(found, "the new game must be listed");
  assert.equal(found.phase, "lobby");
  assert.equal(found.players, 0);
});

test("an admin can start and end a game from the panel", async () => {
  const login = await adminLogin();
  const token = login.json.adminToken;

  const created = await api("/v1/admin/sessions", { method: "POST", body: {}, token });
  const code = created.json.code;

  const first = await api(`/v1/sessions/${code}/join`, { method: "POST", body: { name: "One" } });
  assert.equal(first.status, 201);

  // One player is never enough for a real hunt, even through the admin route.
  const tooSoon = await api(`/v1/admin/sessions/${code}/start`, { method: "POST", body: {}, token });
  assert.equal(tooSoon.status, 409);
  assert.equal(tooSoon.json.error.code, "not_enough_players");

  const second = await api(`/v1/sessions/${code}/join`, { method: "POST", body: { name: "Two" } });
  assert.equal(second.status, 201);

  const started = await api(`/v1/admin/sessions/${code}/start`, { method: "POST", body: {}, token });
  assert.equal(started.status, 200, started.text);

  const running = await api("/v1/admin/sessions", { token });
  const runningGame = running.json.sessions.find((session) => session.code === code);
  assert.equal(runningGame.phase, "running");
  assert.equal(runningGame.players, 2);

  const ended = await api(`/v1/admin/sessions/${code}/end`, { method: "POST", body: {}, token });
  assert.equal(ended.status, 200, ended.text);
  assert.equal(ended.json.phase, "ended");

  const afterEnd = await api("/v1/admin/sessions", { token });
  const endedGame = afterEnd.json.sessions.find((session) => session.code === code);
  assert.equal(endedGame.phase, "ended");
});

test("an admin can create a game with settings", async () => {
  const login = await adminLogin();
  const token = login.json.adminToken;

  const created = await api("/v1/admin/sessions", {
    method: "POST",
    body: {
      config: {
        durationSeconds: 2700,
        revealIntervalSeconds: 60,
        areaRadiusMetres: 1600,
        captureRadiusMetres: 20,
        startingHunterCount: 1,
        centreLat: 53.8037,
        centreLon: -1.5526,
      },
    },
    token,
  });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.config.durationSeconds, 2700);
  assert.equal(created.json.config.revealIntervalSeconds, 60);
  assert.equal(created.json.config.captureRadiusMetres, 20);
  assert.equal(created.json.config.startingHunterCount, 1);
  assert.equal(created.json.area.radiusMetres, 1600);
  assert.equal(created.json.area.centerLat, 53.8037);
  assert.equal(created.json.area.centerLon, -1.5526);

  // Out-of-range settings are clamped, never rejected or left unplayable.
  const clamped = await api("/v1/admin/sessions", {
    method: "POST",
    body: { config: { durationSeconds: 1, areaRadiusMetres: 99999, centreLat: 999 } },
    token,
  });
  assert.equal(clamped.status, 201, clamped.text);
  assert.equal(clamped.json.config.durationSeconds, 60);
  assert.equal(clamped.json.area.radiusMetres, 3000);
  assert.notEqual(clamped.json.area.centerLat, 999);
});

test("admin tokens expire", () => {
  let clock = 1000;
  const auth = new AdminAuth({ code: "LETSGO", now: () => clock, ttlMs: 5000 });
  const result = auth.login("LETSGO", { now: clock, clientKey: "test" });
  assert.equal(result.ok, true);
  assert.equal(auth.authenticate(result.token, clock + 4999), true);
  assert.equal(auth.authenticate(result.token, clock + 5000), false);
});

test("admin helpers reject malformed codes and hash lengths", () => {
  assert.equal(hashesMatch("", ""), false);
  assert.equal(hashesMatch("aa", "bbbb"), false);
  assert.throws(() => new AdminAuth({ code: "" }), /non-empty code/);
  assert.throws(() => new AdminAuth({ code: 42 }), /non-empty code/);

  const auth = new AdminAuth({ code: "LETSGO", ttlMs: 1000, failureWindowMs: 1000 });
  assert.equal(auth.authenticate(null), false);
  assert.equal(auth.authenticate(""), false);
  assert.equal(auth.authenticate("x".repeat(257)), false);
  assert.equal(auth.authenticate("never-issued"), false);
});

test("expired admin failures and tokens are pruned", () => {
  let clock = 0;
  const auth = new AdminAuth({
    code: "LETSGO",
    now: () => clock,
    ttlMs: 1000,
    failureWindowMs: 1000,
    maxFailures: 2,
  });
  const login = auth.login("LETSGO", { now: clock, clientKey: "owner" });
  assert.equal(login.ok, true);
  auth.recordFailure("guesser", 0);
  auth.recordFailure("guesser", 0);
  assert.equal(auth.isRateLimited("guesser", 999), true);
  assert.equal(auth.isRateLimited("guesser", 1000), false);
  assert.equal(auth.failures.has("guesser"), false);

  auth.recordFailure("slow", 0);
  auth.recordFailure("slow", 2000);
  assert.equal(auth.failures.get("slow").count, 1);
  assert.equal(auth.tokens.size, 1);
  auth.prune(2001);
  assert.equal(auth.tokens.size, 0);
  assert.equal(auth.failures.size, 1);
  auth.prune(3001);
  assert.equal(auth.failures.size, 0);
});

test("repeated wrong admin codes are throttled", async () => {
  const localStore = new SessionStore();
  const localAdmin = new AdminAuth({ code: "LETSGO", maxFailures: 3 });
  const localServer = createServer(createHandler({ store: localStore, admin: localAdmin }));
  await new Promise((resolve) => localServer.listen(0, "127.0.0.1", resolve));
  const localBase = `http://127.0.0.1:${localServer.address().port}`;

  async function postCode(code) {
    const response = await fetch(`${localBase}/v1/admin/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
    return response.status;
  }

  try {
    assert.equal(await postCode("WRONG-1"), 401);
    assert.equal(await postCode("WRONG-2"), 401);
    assert.equal(await postCode("WRONG-3"), 401);
    assert.equal(await postCode("WRONG-4"), 429);
    // While throttled, even the real code is refused: that is what makes guessing slow.
    assert.equal(await postCode("LETSGO"), 429);
  } finally {
    await new Promise((resolve) => localServer.close(resolve));
  }
});
