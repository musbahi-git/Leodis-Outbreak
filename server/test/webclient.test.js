// Tests for the browser client: the pure helpers it renders with, and the HTTP contract it
// speaks. The helpers are imported straight from public/core.js so the tests exercise the same
// file the phone downloads.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import {
  ADMIN_AREA_PRESETS,
  LEEDS_PLACES,
  LEEDS_ROUTE_IDS,
  findAreaPreset,
  findPlace,
  leedsRouteCoordinates,
} from "../public/leeds.js";
import { circlePolygon, compassPoint } from "../public/leeds-map.js";
import { LEEDS_ROUTE_DISTANCE_METRES, LEEDS_ROUTE_LINE } from "../public/leeds-route.js";
import { after, before, test } from "node:test";
import { toLocalMetres as serverToLocalMetres } from "../src/geo.js";
import { createHandler } from "../src/http.js";
import { SessionStore } from "../src/store.js";
import {
  alertDetail,
  alertText,
  isNewAlert,
  awardLines,
  connectionStatus,
  describePosition,
  formatClock,
  invitedCode,
  inviteUrl,
  isCompleteCode,
  countLabel,
  mergeEventLog,
  normaliseCode,
  outcomeLabel,
  phaseLabel,
  positionCaption,
  roleLabel,
  summarisePlayers,
  toLocalMetres,
  toMapPoint,
} from "../public/core.js";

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
  return { status: response.status, json, text, headers: response.headers };
}

// ------------------------------------------------------------------ helpers

test("the clock formats minutes and seconds", () => {
  assert.equal(formatClock(0), "0:00");
  assert.equal(formatClock(9), "0:09");
  assert.equal(formatClock(60), "1:00");
  assert.equal(formatClock(125), "2:05");
  assert.equal(formatClock(3599), "59:59");
  assert.equal(formatClock(-5), "0:00");
  assert.equal(formatClock(Number.NaN), "0:00");
});

test("session codes are normalised and validated", () => {
  assert.equal(normaliseCode("ab-12 3c"), "AB123C");
  assert.equal(normaliseCode("abcdefgh"), "ABCDEF");
  assert.equal(normaliseCode(null), "");
  assert.equal(isCompleteCode("abc123"), true);
  assert.equal(isCompleteCode("ABC12"), false);
});

test("invite links carry a valid session code both ways", () => {
  assert.equal(
    inviteUrl("https://leodis-outbreak.onrender.com", "ab-12 3c"),
    "https://leodis-outbreak.onrender.com/play?code=AB123C"
  );
  assert.equal(
    inviteUrl("http://localhost:8080/", "ABC123"),
    "http://localhost:8080/play?code=ABC123"
  );

  assert.equal(invitedCode("?code=ab-12%203c"), "AB123C");
  assert.equal(invitedCode("?code=ABC12"), "", "an incomplete code must not prefill");
  assert.equal(invitedCode("?other=ABC123"), "", "only the code parameter counts");
  assert.equal(invitedCode(""), "");
});

test("labels cover every state the client can display", () => {
  assert.equal(roleLabel("hunter"), "Hunter");
  assert.equal(roleLabel("runner"), "Runner");
  assert.equal(roleLabel(undefined), "Spectator");
  assert.equal(phaseLabel("lobby"), "Lobby");
  assert.equal(phaseLabel("running"), "Hunt in progress");
  assert.equal(phaseLabel("ended"), "Session over");
  assert.equal(outcomeLabel("runnersSurvived"), "Runners survived");
  assert.equal(outcomeLabel("allRunnersCaptured"), "Hunters win");
  assert.equal(outcomeLabel("aborted"), "Session ended");
  assert.equal(outcomeLabel("undecided"), "In progress");
});

test("a lost connection is visible instead of silently retrying", () => {
  assert.equal(connectionStatus(0), "");
  assert.equal(connectionStatus(-1), "");
  assert.equal(connectionStatus(undefined), "");
  assert.equal(connectionStatus(1), "Reconnecting...");
  assert.equal(connectionStatus(2.7), "Reconnecting...");
  assert.equal(connectionStatus(3), "Connection lost. Retrying...");
  assert.equal(connectionStatus(99), "Connection lost. Retrying...");
});

test("position captions distinguish live, revealed and hidden", () => {
  assert.equal(describePosition(null), "position hidden");
  assert.equal(describePosition({ hasPosition: false }), "position hidden");
  assert.equal(describePosition({ hasPosition: true, positionIsLive: true }), "live");
  assert.equal(
    describePosition({ hasPosition: true, positionIsLive: false, positionAgeSeconds: 0.4 }),
    "revealed just now"
  );
  assert.equal(
    describePosition({ hasPosition: true, positionIsLive: false, positionAgeSeconds: 42.6 }),
    "revealed 43 s ago"
  );
});

test("a live position outranks a stale GPS note", () => {
  const nbsp = "\u00A0";

  // Permission can be denied and granted again mid-session; the server's live flag is the truth,
  // so the old note must not sit under a dot that is visibly moving.
  assert.equal(
    positionCaption({
      you: { hasPosition: true, positionIsLive: true },
      gpsNote: "Location permission is required to play.",
      secondsUntilNextReveal: 100,
    }),
    "Your position: live Next reveal in 100" + nbsp + "s."
  );

  assert.equal(
    positionCaption({
      you: { hasPosition: false },
      gpsNote: "Waiting for a GPS fix.",
      secondsUntilNextReveal: 0,
    }),
    "Your position: position hidden Waiting for a GPS fix."
  );

  assert.equal(
    positionCaption({ you: null, gpsNote: "", secondsUntilNextReveal: 0.4 }),
    "Next reveal in 1" + nbsp + "s."
  );
});

test("award lines name the winners without inventing an empty trophy", () => {
  assert.deepEqual(
    awardLines({
      bestZombie: "Ahmad",
      bestZombieCaptures: 3,
      lastSurvivor: "Sara",
      survivors: "",
    }),
    ["Best zombie: Ahmad (3 catches)", "Last survivor: Sara"]
  );
  assert.deepEqual(
    awardLines({
      bestZombie: "Tom",
      bestZombieCaptures: 1,
      lastSurvivor: "",
      survivors: "Ahmad, Sara",
    }),
    ["Best zombie: Tom (1 catch)", "Survivors: Ahmad, Sara"]
  );
  assert.deepEqual(awardLines({}), []);
  assert.deepEqual(awardLines(null), []);
});

test("counts are pluralised for the end screen", () => {
  assert.equal(countLabel(1, "hunter"), "1 hunter");
  assert.equal(countLabel(2, "hunter"), "2 hunters");
  assert.equal(countLabel(0, "hunter"), "0 hunters");
  assert.equal(countLabel(1, "reveal"), "1 reveal");
  assert.equal(countLabel(1, "runner", "runners"), "1 runner");
  assert.equal(countLabel(Number.NaN, "hunter"), "0 hunters");
});

test("player summaries separate runners, hunters and eliminated players", () => {
  const summary = summarisePlayers([
    { role: "runner", state: "active" },
    { role: "hunter", state: "active" },
    { role: "runner", state: "out" },
    { role: "hunter", state: "converted" },
  ]);
  assert.deepEqual(summary, { runners: 1, hunters: 2, out: 1, total: 4 });
  assert.deepEqual(summarisePlayers([]), { runners: 0, hunters: 0, out: 0, total: 0 });
  assert.deepEqual(summarisePlayers(undefined), { runners: 0, hunters: 0, out: 0, total: 0 });
});

test("map points are clamped to the edge of the play area", () => {
  assert.deepEqual(toMapPoint(0, 0, 100), { mx: 0, my: 0 });
  assert.deepEqual(toMapPoint(100, 50, 100), { mx: 1, my: -0.5 });
  assert.deepEqual(toMapPoint(500, -500, 100), { mx: 1, my: 1 });
  assert.deepEqual(toMapPoint(-500, 500, 100), { mx: -1, my: -1 });
});

test("the event log survives a poll that carries no new events", () => {
  const first = mergeEventLog([], [
    { seq: 1, message: "Session created." },
    { seq: 2, message: "Session started." },
  ]);
  assert.deepEqual(first.map((event) => event.seq), [1, 2]);

  // The server returns only events newer than lastSeq, so a quiet poll is an empty delta. The
  // log the player is reading must survive it.
  const second = mergeEventLog(first, []);
  assert.deepEqual(second.map((event) => event.message), ["Session created.", "Session started."]);
  assert.deepEqual(mergeEventLog(first, undefined).length, 2);
});

test("deltas are merged without duplicates and kept in order", () => {
  const merged = mergeEventLog([{ seq: 2, message: "b" }], [
    { seq: 3, message: "c" },
    { seq: 1, message: "a" },
    { seq: 3, message: "c" },
  ]);
  assert.deepEqual(merged.map((event) => event.seq), [1, 2, 3]);
  assert.deepEqual(merged.map((event) => event.message), ["a", "b", "c"]);
});

test("the event log is bounded so a long session cannot grow it forever", () => {
  const events = Array.from({ length: 50 }, (_, index) => ({ seq: index + 1, message: "e" }));
  const merged = mergeEventLog([], events, 10);
  assert.equal(merged.length, 10);
  assert.deepEqual(merged.at(-1), { seq: 50, message: "e" });
  assert.deepEqual(merged[0], { seq: 41, message: "e" });
});

test("the browser projection matches the server projection exactly", () => {
  const origin = { lat: 53.81083, lon: -1.56111 };
  for (const point of [
    { lat: 53.812, lon: -1.559 },
    { lat: 53.809, lon: -1.564 },
    { lat: 53.81083, lon: -1.56111 },
  ]) {
    const expected = serverToLocalMetres(origin, point);
    const actual = toLocalMetres(origin.lat, origin.lon, point.lat, point.lon);
    assert.ok(Math.abs(expected.x - actual.x) < 1e-9, "x differs from the server projection");
    assert.ok(Math.abs(expected.y - actual.y) < 1e-9, "y differs from the server projection");
  }
});

test("the play client has no synthetic position path", async () => {
  // The online game is location-based. A simulation control would let a player appear somewhere
  // they are not, so the shipped client must only use the browser's real geolocation API.
  const files = {
    "app.js": await readFile(new URL("../public/app.js", import.meta.url), "utf8"),
    "core.js": await readFile(new URL("../public/core.js", import.meta.url), "utf8"),
    "location.js": await readFile(new URL("../public/location.js", import.meta.url), "utf8"),
    "index.html": await readFile(new URL("../public/index.html", import.meta.url), "utf8"),
  };

  for (const [name, source] of Object.entries(files)) {
    assert.doesNotMatch(source, /simulat/i, `${name} must not contain a simulation path`);
  }

  assert.match(files["app.js"], /geolocation: navigator\.geolocation/, "app.js must use the real API");
  assert.match(files["location.js"], /watchPosition/, "the location controller must watch real GPS");
  assert.match(files["location.js"], /getCurrentPosition/, "the controller must request a first real fix");
});

// ------------------------------------------------------------------ static files

test("the browser client is served at /play", async () => {
  const response = await api("/play");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/html/);
  assert.match(response.text, /Leodis: Outbreak/);
  assert.match(response.text, /\/play\/app\.js/);
  assert.match(response.text, /id="playtest"/, "the browser must expose the solo playtest");
  assert.match(response.text, /id="lobby-share"/, "a host must be able to share an invite");
  assert.match(response.text, /<summary>How to play<\/summary>/, "a new player needs the rules");
  assert.match(response.text, /id="location-status"/, "the phone must show a visible GPS status");
  assert.match(response.text, /id="game-connection"/, "a dropped connection must be visible in the HUD");
  assert.match(response.text, /class="map-attrib"/, "the map must carry visible data credits");
  assert.match(response.text, /https:\/\/www\.openstreetmap\.org\/copyright/);
  assert.match(response.text, /https:\/\/openfreemap\.org\//);
  assert.match(response.text, /https:\/\/open-meteo\.com\/en\/docs\/elevation-api/);
  assert.match(response.text, /rel="manifest" href="\/play\/manifest\.webmanifest"/);
  assert.match(response.text, /rel="apple-touch-icon" sizes="180x180" href="\/play\/icons\/apple-touch-icon\.png"/);
  assert.match(response.text, /name="apple-mobile-web-app-title" content="Leodis"/);
});

test("the live game gives the phone map room to breathe", async () => {
  const response = await api("/play");
  assert.equal(response.status, 200);
  assert.match(
    response.text,
    /body\[data-screen="game"\] header h1 \{ display: none; \}/,
    "the masthead must collapse while a game is live"
  );
  assert.match(
    response.text,
    /height: clamp\(320px, 48dvh, 440px\)/,
    "the map must grow with the mobile viewport"
  );
  assert.match(response.text, /min-height: 100dvh/, "the shell must use the dynamic viewport");
  assert.match(
    response.text,
    /overscroll-behavior-y: none/,
    "map gestures must not trigger a pull-to-refresh"
  );

  const app = await api("/play/app.js");
  assert.equal(app.status, 200);
  assert.match(
    app.text,
    /document\.body\.dataset\.screen = screenName/,
    "changing screens must drive the compact game layout"
  );
});

test("the installable app manifest describes the real game", async () => {
  const response = await api("/play/manifest.webmanifest");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /application\/manifest\+json/);
  assert.equal(response.headers.get("cache-control"), "no-cache");

  const manifest = JSON.parse(response.text);
  assert.equal(manifest.id, "/play");
  assert.equal(manifest.name, "Leodis: Outbreak");
  assert.equal(manifest.short_name, "Leodis");
  assert.equal(manifest.start_url, "/play");
  assert.equal(manifest.scope, "/play");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.theme_color, "#0B1320");
  assert.equal(manifest.background_color, "#0B1320");
  assert.match(manifest.description, /Leeds/);

  const icons = new Map(manifest.icons.map((icon) => [icon.src, icon]));
  assert.equal(icons.get("/play/icons/icon-192.png").sizes, "192x192");
  assert.equal(icons.get("/play/icons/icon-512.png").sizes, "512x512");
  assert.equal(icons.get("/play/icons/icon-512.png").purpose, "any");
  assert.equal(icons.get("/play/icons/icon-maskable-512.png").purpose, "maskable");

  // Serve the real PNG bytes, not just an allow-list entry that returns a 404.
  for (const path of [
    "/play/icons/icon-192.png",
    "/play/icons/icon-512.png",
    "/play/icons/icon-maskable-512.png",
    "/play/icons/apple-touch-icon.png",
  ]) {
    const icon = await fetch(baseUrl + path);
    assert.equal(icon.status, 200, `${path} must be served`);
    assert.match(icon.headers.get("content-type"), /image\/png/);
    const bytes = new Uint8Array(await icon.arrayBuffer());
    assert.deepEqual(
      [...bytes.slice(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      `${path} must be a PNG`
    );
  }
});

test("the client scripts are served as javascript", async () => {
  const app = await api("/play/app.js");
  assert.equal(app.status, 200);
  assert.match(app.headers.get("content-type"), /javascript/);
  assert.match(app.text, /onJoin/);
  assert.match(app.text, /onPlaytest/);
  assert.match(app.text, /navigator\.share/, "iOS must get the native share sheet when available");
  assert.match(app.text, /navigator\.clipboard\.writeText/, "desktop must still be able to copy the link");
  assert.match(app.text, /invitedCode\(window\.location\.search\)/, "an invite must prefill the code");
  assert.match(
    app.text,
    /navigator\.wakeLock\.request\("screen"\)/,
    "a live hunt must ask to keep the screen awake"
  );
  assert.match(
    app.text,
    /else releaseWakeLock\(\);/,
    "leaving the live hunt must release the screen wake lock"
  );
  assert.match(
    app.text,
    /addEventListener\("visibilitychange", resumeWakeLock\)/,
    "returning to the tab must reacquire the screen wake lock"
  );
  assert.match(
    app.text,
    /addEventListener\("pageshow", resumeWakeLock\)/,
    "a page restored from the back-forward cache must reacquire the screen wake lock"
  );
  assert.match(
    app.text,
    /addEventListener\("focus", resumeWakeLock\)/,
    "refocusing the game must reacquire the screen wake lock"
  );

  const location = await api("/play/location.js");
  assert.equal(location.status, 200);
  assert.match(location.headers.get("content-type"), /javascript/);
  assert.match(location.text, /export class LocationTracker/);

  const core = await api("/play/core.js");
  assert.equal(core.status, 200);
  assert.match(core.headers.get("content-type"), /javascript/);
  assert.match(core.text, /export function formatClock/);

  const leeds = await api("/play/leeds.js");
  assert.equal(leeds.status, 200);
  assert.match(leeds.headers.get("content-type"), /javascript/);
  assert.match(leeds.text, /University of Leeds/);

  const map = await api("/play/leeds-map.js");
  assert.equal(map.status, 200);
  assert.match(map.headers.get("content-type"), /javascript/);
  assert.match(map.text, /leeds-buildings-3d/, "the map must extrude real building footprints");
  assert.match(map.text, /fill-extrusion/, "buildings must be rendered as 3D volumes");
  assert.match(map.text, /map\.setTerrain/, "the map must use real elevation");
  assert.match(map.text, /elevation-tiles-prod/, "the map must use the Copernicus terrain tiles");
  assert.match(map.text, /attributionControl: false/, "the custom credits replace the default control");

  const route = await api("/play/leeds-route.js");
  assert.equal(route.status, 200);
  assert.match(route.headers.get("content-type"), /javascript/);
  assert.match(route.text, /LEEDS_ROUTE_LINE/);

  const vendor = await api("/play/vendor/maplibre-gl.js");
  assert.equal(vendor.status, 200);
  assert.match(vendor.headers.get("content-type"), /javascript/);
  assert.match(vendor.text.slice(0, 200), /MapLibre/);

  const css = await api("/play/vendor/maplibre-gl.css");
  assert.equal(css.status, 200);
  assert.match(css.headers.get("content-type"), /text\/css/);
});

test("the Leeds map data is real, bounded and routable", () => {
  assert.ok(LEEDS_PLACES.length >= 15);
  for (const place of LEEDS_PLACES) {
    assert.ok(place.lat > 53.79 && place.lat < 53.82, `${place.id} latitude is in Leeds`);
    assert.ok(place.lon > -1.58 && place.lon < -1.53, `${place.id} longitude is in Leeds`);
    assert.ok(place.elevationMetres > 0, `${place.id} has a real elevation`);
    assert.ok(findPlace(place.id), `${place.id} can be looked up`);
  }
  for (const id of LEEDS_ROUTE_IDS) {
    assert.ok(findPlace(id), `route landmark ${id} exists`);
  }
  assert.ok(ADMIN_AREA_PRESETS.length >= 4);
  for (const preset of ADMIN_AREA_PRESETS) {
    assert.ok(preset.radiusMetres >= 30 && preset.radiusMetres <= 3000);
    assert.equal(findAreaPreset(preset.id), preset);
  }
  assert.equal(findPlace("not-a-place"), null);
  assert.equal(findAreaPreset("not-a-preset"), null);

  const route = leedsRouteCoordinates();
  assert.equal(route.length, LEEDS_ROUTE_IDS.length);
  for (const coordinate of route) {
    assert.equal(coordinate.length, 2);
    assert.ok(Number.isFinite(coordinate[0]) && Number.isFinite(coordinate[1]));
  }
});

test("unknown client paths are a clean 404", async () => {
  const response = await api("/play/nope.js");
  assert.equal(response.status, 404);
  assert.equal(response.json.ok, false);
  assert.equal(response.json.error.code, "not_found");
});

// ------------------------------------------------------------------ contract

test("the exact sequence the browser performs returns what it renders", async () => {
  const created = await api("/v1/sessions", { method: "POST", body: {} });
  assert.equal(created.status, 201, created.text);
  const { code, organiserToken } = created.json;

  // A normal hunt needs two players: the browser disables Start until then. The separate solo
  // playtest has its own explicit practice request, covered by the next test.
  const host = await api(`/v1/sessions/${code}/join`, { method: "POST", body: { name: "Browser" } });
  assert.equal(host.status, 201, host.text);
  const guest = await api(`/v1/sessions/${code}/join`, { method: "POST", body: { name: "Guest" } });
  assert.equal(guest.status, 201, guest.text);

  const started = await api(`/v1/sessions/${code}/start`, {
    method: "POST",
    body: {},
    token: organiserToken,
  });
  assert.equal(started.status, 200, started.text);

  const synced = await api("/v1/sync", {
    method: "POST",
    body: { code, lastSeq: 0, waitMs: 0, position: { lat: 53.8109, lon: -1.5612, accuracy: 8 } },
    token: host.json.playerToken,
  });
  assert.equal(synced.status, 200, synced.text);

  const snapshot = synced.json.snapshot;
  assert.equal(snapshot.code, code);
  assert.equal(snapshot.phase, "running");
  assert.equal(typeof snapshot.remainingSeconds, "number");
  assert.equal(typeof snapshot.secondsUntilNextReveal, "number");
  assert.equal(typeof snapshot.elapsedSeconds, "number");
  assert.equal(typeof snapshot.revealsPublished, "number");
  assert.ok(Array.isArray(snapshot.events));
  assert.ok(Array.isArray(snapshot.players));
  assert.ok(snapshot.area && typeof snapshot.area.centerLat === "number");
  assert.ok(snapshot.you && typeof snapshot.you.role === "string");

  // Two players means one hunter and one runner, decided by the server.
  const roles = snapshot.players.map((player) => player.role).sort();
  assert.deepEqual(roles, ["hunter", "runner"]);

  const me = snapshot.players.find((player) => player.you);
  assert.ok(me, "the snapshot must include the caller");
  assert.equal(me.hasPosition, true);
  assert.equal(me.positionIsLive, true);
  assert.equal(typeof me.position.lat, "number");
  assert.equal(typeof me.position.lon, "number");

  // The HUD and map only read fields that are present and non-null.
  for (const player of snapshot.players) {
    assert.equal(typeof player.hasPosition, "boolean");
    assert.equal(typeof player.positionIsLive, "boolean");
    assert.equal(typeof player.positionAgeSeconds, "number");
    if (player.hasPosition) {
      assert.equal(typeof player.position.lat, "number");
      assert.equal(typeof player.position.lon, "number");
    }
  }
});

test("the solo playtest is one real player at the phone's position", async () => {
  const centreLat = 53.80657;
  const centreLon = -1.55579;

  const created = await api("/v1/sessions", {
    method: "POST",
    body: {
      config: {
        centreLat,
        centreLon,
        areaRadiusMetres: 300,
        durationSeconds: 1200,
        revealIntervalSeconds: 60,
        startingHunterCount: 0,
        boundaryStrikeLimit: 10,
      },
    },
  });
  assert.equal(created.status, 201, created.text);
  assert.deepEqual(created.json.area, {
    centerLat: centreLat,
    centerLon: centreLon,
    radiusMetres: 300,
  });

  const { code, organiserToken } = created.json;
  const joined = await api(`/v1/sessions/${code}/join`, {
    method: "POST",
    body: { name: "Playtest" },
  });
  assert.equal(joined.status, 201, joined.text);

  const started = await api(`/v1/sessions/${code}/start`, {
    method: "POST",
    body: { practice: true },
    token: organiserToken,
  });
  assert.equal(started.status, 200, started.text);

  const synced = await api("/v1/sync", {
    method: "POST",
    body: {
      code,
      lastSeq: 0,
      waitMs: 0,
      position: { lat: centreLat, lon: centreLon, accuracy: 8 },
    },
    token: joined.json.playerToken,
  });
  assert.equal(synced.status, 200, synced.text);

  const snapshot = synced.json.snapshot;
  assert.equal(snapshot.phase, "running");
  assert.equal(snapshot.players.length, 1);
  assert.equal(snapshot.players[0].role, "runner");
  assert.equal(snapshot.players[0].hasPosition, true);
  assert.equal(snapshot.area.centerLat, centreLat);
  assert.equal(snapshot.area.centerLon, centreLon);
  assert.equal(snapshot.area.radiusMetres, 300);
  assert.ok(
    snapshot.events.some((event) => /Practice session: no hunters/.test(event.message)),
    "the server must mark this as a practice session"
  );
});

test("the Docker image ships the browser client", async () => {
  const dockerfile = await readFile(new URL("../Dockerfile", import.meta.url), "utf8");
  assert.match(
    dockerfile,
    /^COPY public \.\/public$/m,
    "the image must copy public/ or /play fails on a deployed server",
  );
});

test("a second browser sees the first player in the lobby", async () => {
  const created = await api("/v1/sessions", { method: "POST", body: {} });
  const code = created.json.code;

  const first = await api(`/v1/sessions/${code}/join`, { method: "POST", body: { name: "One" } });
  const second = await api(`/v1/sessions/${code}/join`, { method: "POST", body: { name: "Two" } });
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);

  const synced = await api("/v1/sync", {
    method: "POST",
    body: { code, lastSeq: 0, waitMs: 0 },
    token: second.json.playerToken,
  });

  const names = synced.json.snapshot.players.map((player) => player.name).sort();
  assert.deepEqual(names, ["One", "Two"]);
  assert.equal(synced.json.snapshot.phase, "lobby");
});

test("the map draws a real circle and a real compass", () => {
  const centre = { lat: 53.81083, lon: -1.56111 };
  const ring = circlePolygon(centre.lat, centre.lon, 280, 64);
  assert.equal(ring.length, 65);
  assert.deepEqual(ring[0], ring[ring.length - 1]);
  for (const point of ring) {
    const local = toLocalMetres(centre.lat, centre.lon, point[1], point[0]);
    const distance = Math.hypot(local.x, local.y);
    assert.ok(Math.abs(distance - 280) < 2, `ring point is ${distance} m from the centre`);
  }
  assert.equal(compassPoint(0), "N");
  assert.equal(compassPoint(90), "E");
  assert.equal(compassPoint(180), "S");
  assert.equal(compassPoint(270), "W");
  assert.equal(compassPoint(-45), "NW");
});

test("the Leeds route is real road geometry inside the city", () => {
  assert.equal(LEEDS_ROUTE_DISTANCE_METRES, 20664);
  assert.ok(LEEDS_ROUTE_LINE.length > 1000, "the route follows roads, not straight lines");
  for (const [lon, lat] of LEEDS_ROUTE_LINE) {
    assert.ok(lat > 53.788 && lat < 53.814, `route latitude ${lat} is in Leeds`);
    assert.ok(lon > -1.578 && lon < -1.532, `route longitude ${lon} is in Leeds`);
  }
});

test("the hunter warning names who is close and how close", () => {
  assert.equal(alertText(null), "");
  assert.equal(alertText({ hunterNear: false, distanceMetres: 5 }), "");
  assert.equal(alertDetail({ hunterNear: false }), "");

  const close = { hunterNear: true, hunterName: "Sara", distanceMetres: 41.6, issuedCount: 1 };
  assert.equal(alertDetail(close), "Sara is 42 m away.");
  assert.equal(alertText(close), "A zombie is nearby! Sara is 42 m away.");

  const nameless = { hunterNear: true, hunterName: "", distanceMetres: 9 };
  assert.equal(alertText(nameless), "A zombie is nearby! A zombie is 9 m away.");
});

test("only a warning the player has not seen counts as new", () => {
  assert.equal(isNewAlert(null, 0), false);
  assert.equal(isNewAlert({ hunterNear: false, issuedCount: 3 }, 0), false);
  assert.equal(isNewAlert({ hunterNear: true, issuedCount: 1 }, 0), true);
  assert.equal(isNewAlert({ hunterNear: true, issuedCount: 1 }, 1), false);
  assert.equal(isNewAlert({ hunterNear: true, issuedCount: 2 }, 1), true);
  assert.equal(isNewAlert({ hunterNear: true, issuedCount: 2 }, "not a number"), true);
});