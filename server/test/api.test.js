import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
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
  // Mirrors the real server's tick loop, which is what applies proximity captures.
  store.tickAll(Date.now());
  tickTimer = setInterval(() => store.tickAll(Date.now()), 100);
});

after(async () => {
  clearInterval(tickTimer);
  await new Promise((resolve) => server.close(resolve));
});

// The tick applies close-contact captures. A test that posts positions inside the
// capture radius and then tags would race it: the tick can convert the runner
// first, and the tag then correctly reports that the target is no longer a runner.
// Pausing the tick keeps the HTTP tag path deterministic; the capture rules
// themselves are covered directly in session.test.js.
function pauseTicks() {
  clearInterval(tickTimer);
  tickTimer = null;
}

function resumeTicks() {
  if (!tickTimer) {
    tickTimer = setInterval(() => store.tickAll(Date.now()), 100);
  }
}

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

async function createSession(config) {
  const response = await api("/v1/sessions", { method: "POST", body: { config } });
  assert.equal(response.status, 201, response.text);
  return response.json;
}

async function joinPlayer(code, name) {
  const response = await api(`/v1/sessions/${code}/join`, { method: "POST", body: { name } });
  assert.equal(response.status, 201, response.text);
  return response.json;
}

test("health endpoint reports the service", async () => {
  const response = await api("/healthz");
  assert.equal(response.status, 200);
  assert.equal(response.json.ok, true);
  assert.equal(response.json.service, "leodis-outbreak-server");
  assert.equal(response.json.readiness, "ok");
  assert.equal(typeof response.json.sessions, "number");
});

test("the root page is human readable", async () => {
  const response = await api("/");
  assert.equal(response.status, 200);
  assert.match(response.text, /Leodis: Outbreak server/);
});

test("the root page never leaks session codes", async () => {
  const created = await createSession({});
  const response = await api("/");
  assert.equal(response.status, 200);
  assert.ok(!response.text.includes(created.code), "session code must not appear on the public page");
  assert.match(response.text, /active session/);
});

test("a full session can be created, joined, played and ended", async () => {
  const created = await createSession({
    durationSeconds: 600,
    revealIntervalSeconds: 60,
    startingHunterCount: 1,
  });
  assert.match(created.code, /^[A-Z2-9]{6}$/);
  assert.ok(created.organiserToken.length >= 32);
  assert.equal(created.config.durationSeconds, 600);

  const info = await api(`/v1/sessions/${created.code}`);
  assert.equal(info.status, 200);
  assert.equal(info.json.phase, "lobby");
  assert.equal(info.json.playerCount, 0);

  const players = [];
  for (const name of ["Ahmad", "Sara", "Tom"]) {
    players.push(await joinPlayer(created.code, name));
  }
  assert.equal((await api(`/v1/sessions/${created.code}`)).json.playerCount, 3);

  const started = await api(`/v1/sessions/${created.code}/start`, {
    method: "POST",
    token: created.organiserToken,
    body: {},
  });
  assert.equal(started.status, 200, started.text);

  const first = players[0];
  const synced = await api("/v1/sync", {
    method: "POST",
    token: first.playerToken,
    body: { code: created.code, lastSeq: 0, waitMs: 0 },
  });
  assert.equal(synced.status, 200, synced.text);
  assert.equal(synced.json.snapshot.phase, "running");
  assert.equal(synced.json.snapshot.players.length, 3);
  assert.ok(synced.json.snapshot.events.length > 0);
  assert.equal(synced.json.snapshot.you.id, first.playerId);

  // Every player gets exactly one identity, and roles differ.
  const roles = synced.json.snapshot.players.map((player) => player.role);
  assert.equal(roles.filter((role) => role === "hunter").length, 1);

  const announce = await api(`/v1/sessions/${created.code}/announce`, {
    method: "POST",
    token: created.organiserToken,
    body: { message: "Two minutes left." },
  });
  assert.equal(announce.status, 200);

  const ended = await api(`/v1/sessions/${created.code}/end`, {
    method: "POST",
    token: created.organiserToken,
  });
  assert.equal(ended.status, 200);
  assert.equal(ended.json.phase, "ended");

  const afterEnd = await api("/v1/sync", {
    method: "POST",
    token: first.playerToken,
    body: { code: created.code, lastSeq: 0, waitMs: 0 },
  });
  assert.equal(afterEnd.json.snapshot.phase, "ended");
});

test("position updates and captures work over HTTP", async () => {
  const created = await createSession({
    durationSeconds: 600,
    revealIntervalSeconds: 60,
    startingHunterCount: 1,
    captureRadiusMetres: 12,
  });
  const players = [];
  for (const name of ["Ahmad", "Sara"]) {
    players.push(await joinPlayer(created.code, name));
  }
  await api(`/v1/sessions/${created.code}/start`, {
    method: "POST",
    token: created.organiserToken,
    body: {},
  });

  const view = async (player) =>
    (
      await api("/v1/sync", {
        method: "POST",
        token: player.playerToken,
        body: { code: created.code, lastSeq: 0, waitMs: 0 },
      })
    ).json.snapshot;

  const snapshot = await view(players[0]);
  const hunter = snapshot.players.find((player) => player.role === "hunter");
  const runner = snapshot.players.find((player) => player.role === "runner");
  const hunterPlayer = players.find((player) => player.playerId === hunter.id);
  const runnerPlayer = players.find((player) => player.playerId === runner.id);

  const centre = { lat: 53.81083, lon: -1.56111 };
  const north = (metres) => ({ lat: centre.lat + metres / 111320, lon: centre.lon });

  const hunterSync = await api("/v1/sync", {
    method: "POST",
    token: hunterPlayer.playerToken,
    body: { code: created.code, lastSeq: 0, waitMs: 0, position: { ...north(120), accuracy: 5 } },
  });
  assert.equal(hunterSync.json.positionStatus.accepted, true);

  const runnerSync = await api("/v1/sync", {
    method: "POST",
    token: runnerPlayer.playerToken,
    body: { code: created.code, lastSeq: 0, waitMs: 0, position: { ...north(124), accuracy: 5 } },
  });
  assert.equal(runnerSync.json.positionStatus.accepted, true);

  // The proximity capture runs on the server tick; give it a moment.
  await new Promise((resolve) => setTimeout(resolve, 700));

  const afterCapture = await view(players[0]);
  const capturedView = afterCapture.players.find((player) => player.id === runner.id);
  assert.equal(capturedView.state, "converted");
  assert.equal(capturedView.role, "hunter");
});

test("a tag by a hunter captures a runner in range", async (t) => {
  pauseTicks();
  t.after(resumeTicks);
  const created = await createSession({ startingHunterCount: 1, durationSeconds: 600 });
  const players = [];
  for (const name of ["Ahmad", "Sara"]) {
    players.push(await joinPlayer(created.code, name));
  }
  await api(`/v1/sessions/${created.code}/start`, {
    method: "POST",
    token: created.organiserToken,
    body: {},
  });

  const snapshot = (
    await api("/v1/sync", {
      method: "POST",
      token: players[0].playerToken,
      body: { code: created.code, lastSeq: 0, waitMs: 0 },
    })
  ).json.snapshot;
  const hunter = snapshot.players.find((player) => player.role === "hunter");
  const runner = snapshot.players.find((player) => player.role === "runner");
  const hunterPlayer = players.find((player) => player.playerId === hunter.id);
  const runnerPlayer = players.find((player) => player.playerId === runner.id);

  const centre = { lat: 53.81083, lon: -1.56111 };
  const north = (metres) => ({ lat: centre.lat + metres / 111320, lon: centre.lon });

  await api("/v1/sync", {
    method: "POST",
    token: hunterPlayer.playerToken,
    body: { code: created.code, lastSeq: 0, waitMs: 0, position: { ...north(60), accuracy: 4 } },
  });
  await api("/v1/sync", {
    method: "POST",
    token: runnerPlayer.playerToken,
    body: { code: created.code, lastSeq: 0, waitMs: 0, position: { ...north(66), accuracy: 4 } },
  });
  const tagged = await api("/v1/sync", {
    method: "POST",
    token: hunterPlayer.playerToken,
    body: {
      code: created.code,
      lastSeq: 0,
      waitMs: 0,
      action: { type: "tag", targetId: runner.id },
    },
  });
  assert.equal(tagged.status, 200);
  assert.equal(tagged.json.actionStatus.ok, true);
  const captured = tagged.json.snapshot.players.find((player) => player.id === runner.id);
  assert.equal(captured.state, "converted");
});

test("long-poll waits for a change and returns early when one happens", async () => {
  const created = await createSession({ startingHunterCount: 1 });
  const ahmad = await joinPlayer(created.code, "Ahmad");

  const current = await api("/v1/sync", {
    method: "POST",
    token: ahmad.playerToken,
    body: { code: created.code, lastSeq: 0, waitMs: 0 },
  });
  const seq = current.json.snapshot.seq;

  const started = Date.now();
  const idle = await api("/v1/sync", {
    method: "POST",
    token: ahmad.playerToken,
    body: { code: created.code, lastSeq: seq, waitMs: 400 },
  });
  const idleElapsed = Date.now() - started;
  assert.equal(idle.status, 200);
  assert.ok(idleElapsed >= 350, `expected to wait, waited ${idleElapsed} ms`);
  assert.equal(idle.json.unchanged, true);

  // Ask for a long wait, then have another player join: the waiter must wake up early.
  const waitPromise = api("/v1/sync", {
    method: "POST",
    token: ahmad.playerToken,
    body: { code: created.code, lastSeq: seq, waitMs: 5000 },
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const changeStarted = Date.now();
  await joinPlayer(created.code, "Sara");
  const woken = await waitPromise;
  const changeElapsed = Date.now() - changeStarted;
  assert.equal(woken.json.unchanged, false);
  assert.ok(changeElapsed < 1500, `expected a prompt wake-up, took ${changeElapsed} ms`);
  assert.ok(
    woken.json.snapshot.events.some((event) => event.message.includes("Sara")),
    "the join event should be delivered"
  );
});

test("a finished session can be replayed for everyone", async () => {
  const created = await createSession({
    durationSeconds: 600,
    revealIntervalSeconds: 60,
    startingHunterCount: 1,
  });
  const one = await joinPlayer(created.code, "One");
  const two = await joinPlayer(created.code, "Two");

  await api(`/v1/sessions/${created.code}/start`, {
    method: "POST",
    token: created.organiserToken,
    body: {},
  });

  const tooEarly = await api(`/v1/sessions/${created.code}/rematch`, {
    method: "POST",
    token: one.playerToken,
    body: {},
  });
  assert.equal(tooEarly.status, 409);
  assert.equal(tooEarly.json.error.code, "not_ended");

  await api(`/v1/sessions/${created.code}/end`, {
    method: "POST",
    token: created.organiserToken,
    body: {},
  });

  const wrongPlayer = await api(`/v1/sessions/${created.code}/rematch`, {
    method: "POST",
    token: "not-a-player",
    body: {},
  });
  assert.equal(wrongPlayer.status, 401);

  const rematch = await api(`/v1/sessions/${created.code}/rematch`, {
    method: "POST",
    token: two.playerToken,
    body: {},
  });
  assert.equal(rematch.status, 200, rematch.text);
  assert.equal(rematch.json.code, created.code);
  assert.equal(rematch.json.config.durationSeconds, 600);

  const synced = await api("/v1/sync", {
    method: "POST",
    token: one.playerToken,
    body: { code: created.code, lastSeq: 0, waitMs: 0 },
  });
  assert.equal(synced.status, 200, synced.text);
  assert.equal(synced.json.snapshot.phase, "running");
  assert.equal(synced.json.snapshot.outcome, "undecided");
  assert.equal(synced.json.snapshot.players.length, 2);
  assert.equal(
    synced.json.snapshot.players.filter((player) => player.role === "hunter").length,
    1
  );
  assert.ok(synced.json.snapshot.events.some((event) => event.message.includes("Session started")));
  assert.ok(
    !synced.json.snapshot.events.some((event) => event.message.includes("Session ended")),
    "the previous hunt's events must not leak into the rematch"
  );

  const twice = await api(`/v1/sessions/${created.code}/rematch`, {
    method: "POST",
    token: one.playerToken,
    body: {},
  });
  assert.equal(twice.status, 409);
  assert.equal(twice.json.error.code, "not_ended");
});

test("error responses are specific", async () => {
  const missing = await api("/v1/sessions/ZZZZZZ");
  assert.equal(missing.status, 404);
  assert.equal(missing.json.error.code, "session_not_found");

  const badCode = await api("/v1/sessions/ABC");
  assert.equal(badCode.status, 400);
  assert.equal(badCode.json.error.code, "invalid_code");

  const noToken = await api("/v1/sync", { method: "POST", body: { code: "ABC123" } });
  assert.equal(noToken.status, 401);
  assert.equal(noToken.json.error.code, "missing_token");

  const created = await createSession({});
  const wrongOrganiser = await api(`/v1/sessions/${created.code}/start`, {
    method: "POST",
    token: "not-the-organiser",
    body: {},
  });
  assert.equal(wrongOrganiser.status, 403);

  const notEnoughPlayers = await api(`/v1/sessions/${created.code}/start`, {
    method: "POST",
    token: created.organiserToken,
    body: {},
  });
  assert.equal(notEnoughPlayers.status, 409);
  assert.equal(notEnoughPlayers.json.error.code, "not_enough_players");

  const duplicate = await joinPlayer(created.code, "Ahmad");
  assert.ok(duplicate.playerToken);
  const sameName = await api(`/v1/sessions/${created.code}/join`, {
    method: "POST",
    body: { name: "ahmad" },
  });
  assert.equal(sameName.status, 409);
  assert.equal(sameName.json.error.code, "name_taken");

  const badJson = await fetch(`${baseUrl}/v1/sync`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer dummy-token" },
    body: "{not json",
  });
  assert.equal(badJson.status, 400);

  const unknownRoute = await api("/v1/nope");
  assert.equal(unknownRoute.status, 404);
  assert.equal(unknownRoute.json.error.code, "not_found");
});

test("request parsing accepts empty bodies and refuses non-object JSON", async () => {
  const options = await fetch(`${baseUrl}/v1/sessions`, { method: "OPTIONS" });
  assert.equal(options.status, 204);
  assert.equal(options.headers.get("access-control-allow-origin"), "*");
  assert.match(options.headers.get("access-control-allow-methods"), /POST/);

  const empty = await fetch(`${baseUrl}/v1/sessions`, { method: "POST" });
  assert.equal(empty.status, 201, await empty.text());

  const arrayBody = await fetch(`${baseUrl}/v1/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "[]",
  });
  assert.equal(arrayBody.status, 400);
  assert.equal((await arrayBody.json()).error.code, "invalid_body");
});

test("session actions require the right role and a real message", async () => {
  const created = await createSession({});
  const joined = await joinPlayer(created.code, "Ahmad");

  const endedByPlayer = await api(`/v1/sessions/${created.code}/end`, {
    method: "POST",
    token: joined.playerToken,
  });
  assert.equal(endedByPlayer.status, 403);
  assert.equal(endedByPlayer.json.error.code, "not_organiser");

  const announcedByPlayer = await api(`/v1/sessions/${created.code}/announce`, {
    method: "POST",
    token: joined.playerToken,
    body: { message: "Hello" },
  });
  assert.equal(announcedByPlayer.status, 403);
  assert.equal(announcedByPlayer.json.error.code, "not_organiser");

  const emptyAnnouncement = await api(`/v1/sessions/${created.code}/announce`, {
    method: "POST",
    token: created.organiserToken,
    body: { message: "   " },
  });
  assert.equal(emptyAnnouncement.status, 400);
  assert.equal(emptyAnnouncement.json.error.code, "empty_message");

  const wrongMethod = await api(`/v1/sessions/${created.code}/join`);
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.json.error.code, "method_not_allowed");
});

test("sync rejects bad codes and tokens and flags a reset", async () => {
  const created = await createSession({});
  const joined = await joinPlayer(created.code, "Ahmad");

  const badCode = await api("/v1/sync", {
    method: "POST",
    token: joined.playerToken,
    body: { lastSeq: 0 },
  });
  assert.equal(badCode.status, 400);
  assert.equal(badCode.json.error.code, "invalid_code");

  const badToken = await api("/v1/sync", {
    method: "POST",
    token: "not-a-player",
    body: { code: created.code, lastSeq: 0 },
  });
  assert.equal(badToken.status, 401);
  assert.equal(badToken.json.error.code, "invalid_token");

  const reset = await api("/v1/sync", {
    method: "POST",
    token: joined.playerToken,
    body: { code: created.code, lastSeq: 999999, waitMs: 0 },
  });
  assert.equal(reset.status, 200, reset.text);
  assert.equal(reset.json.reset, true);
  assert.equal(reset.json.unchanged, true);
});

test("config values are clamped and echoed back", async () => {
  const created = await createSession({ durationSeconds: 5, revealIntervalSeconds: 1 });
  assert.equal(created.config.durationSeconds, 60);
  assert.equal(created.config.revealIntervalSeconds, 15);
});

test("the store restores sessions from a snapshot", async () => {
  const created = await createSession({ durationSeconds: 900 });
  const serialised = JSON.parse(JSON.stringify(store.toJSON()));
  const restored = new SessionStore();
  const loaded = restored.loadJSON(serialised);
  assert.ok(loaded >= 1);
  const session = restored.get(created.code);
  assert.ok(session);
  assert.equal(session.authenticateOrganiser(created.organiserToken), true);
});

test("ranging tokens are relayed over HTTP between two close players", async () => {
  const created = await createSession({
    durationSeconds: 600,
    revealIntervalSeconds: 60,
    startingHunterCount: 1,
    captureRadiusMetres: 12,
  });
  const players = [];
  for (const name of ["Ahmad", "Sara"]) {
    players.push(await joinPlayer(created.code, name));
  }
  await api(`/v1/sessions/${created.code}/start`, {
    method: "POST",
    token: created.organiserToken,
    body: {},
  });

  const centre = { lat: 53.81083, lon: -1.56111 };
  const north = (metres) => ({ lat: centre.lat + metres / 111320, lon: centre.lon });
  const sync = (player, body) =>
    api("/v1/sync", {
      method: "POST",
      token: player.playerToken,
      body: { code: created.code, lastSeq: 0, waitMs: 0, ...body },
    });

  const [a, b] = players;
  // 15 m apart: close enough to range, outside the 12 m capture radius.
  const placedA = await sync(a, { position: { ...north(200), accuracy: 5 } });
  assert.equal(placedA.json.positionStatus.accepted, true, placedA.text);
  const placedB = await sync(b, { position: { ...north(215), accuracy: 5 } });
  assert.equal(placedB.json.positionStatus.accepted, true, placedB.text);

  const measured = await sync(a, { range: { peerId: b.playerId, distanceMetres: 15 } });
  assert.equal(measured.json.ranging.measurement.ok, true, measured.text);

  const offered = await sync(a, { ranging: { peerId: b.playerId, token: "token-from-a" } });
  assert.equal(offered.json.ranging.status.ok, true, offered.text);
  assert.equal(offered.json.ranging.status.paired, false);
  assert.deepEqual(offered.json.ranging.deliveries, []);

  const answered = await sync(b, { ranging: { peerId: a.playerId, token: "token-from-b" } });
  assert.equal(answered.json.ranging.status.paired, true, answered.text);
  assert.equal(answered.json.ranging.deliveries.length, 1);
  assert.equal(answered.json.ranging.deliveries[0].peerId, a.playerId);
  assert.equal(answered.json.ranging.deliveries[0].token, "token-from-a");

  const collected = await sync(a, {});
  assert.equal(collected.json.ranging.status, null);
  assert.equal(collected.json.ranging.deliveries.length, 1);
  assert.equal(collected.json.ranging.deliveries[0].peerId, b.playerId);
  assert.equal(collected.json.ranging.deliveries[0].token, "token-from-b");
  assert.deepEqual(collected.json.ranging.pending, []);
});