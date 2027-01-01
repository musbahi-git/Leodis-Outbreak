// Browser client for the Leodis: Outbreak server. This is the same HTTP contract the Unity
// client uses, so a browser play test exercises the real server, not a mock.

import {
  formatClock,
  roleLabel,
  phaseLabel,
  outcomeLabel,
  awardLines,
  alertText,
  alertDetail,
  isNewAlert,
  summarisePlayers,
  positionCaption,
  normaliseCode,
  isCompleteCode,
  countLabel,
  mergeEventLog,
  inviteUrl,
  invitedCode,
  connectionStatus,
} from "./core.js";
import { ADMIN_AREA_PRESETS, findAreaPreset } from "./leeds.js";
import { createLeedsMap, compassPoint } from "./leeds-map.js";
import { LocationTracker, LOCATION_STATUS, describeLocationFix } from "./location.js";

const $ = (id) => document.getElementById(id);

const els = {
  status: $("status"),
  home: $("screen-home"),
  lobby: $("screen-lobby"),
  game: $("screen-game"),
  end: $("screen-end"),
  name: $("name"),
  code: $("code"),
  join: $("join"),
  host: $("host"),
  playtest: $("playtest"),
  locationCheck: $("location-check"),
  locationStatus: $("location-status"),
  homeNote: $("home-note"),
  lobbyCode: $("lobby-code"),
  lobbyShare: $("lobby-share"),
  lobbyPlayers: $("lobby-players"),
  lobbyNote: $("lobby-note"),
  start: $("start"),
  leave: $("leave"),
  gamePhase: $("game-phase"),
  gameTimer: $("game-timer"),
  gameRole: $("game-role"),
  gameConnection: $("game-connection"),
  gameAlert: $("game-alert"),
  gameAlertDetail: $("game-alert-detail"),
  alertEnable: $("alert-enable"),
  map: $("map"),
  mapLoading: $("map-loading"),
  compassNeedle: $("compass-needle"),
  compassBearing: $("compass-bearing"),
  mapFollow: $("map-follow"),
  mapRoute: $("map-route"),
  gameCaption: $("game-caption"),
  events: $("events"),
  endButton: $("end"),
  endResult: $("end-result"),
  endSummary: $("end-summary"),
  endAwards: $("end-awards"),
  back: $("back"),
  adminOpen: $("admin-open"),
  adminLogin: $("screen-admin-login"),
  adminCode: $("admin-code"),
  adminUnlock: $("admin-unlock"),
  adminLoginNote: $("admin-login-note"),
  adminCancel: $("admin-cancel"),
  adminPanel: $("screen-admin"),
  adminNote: $("admin-note"),
  adminCreate: $("admin-create"),
  adminPreset: $("admin-preset"),
  adminDuration: $("admin-duration"),
  adminReveal: $("admin-reveal"),
  adminRadius: $("admin-radius"),
  adminCapture: $("admin-capture"),
  adminHunters: $("admin-hunters"),
  adminLat: $("admin-lat"),
  adminLon: $("admin-lon"),
  adminSessions: $("admin-sessions"),
  adminRefresh: $("admin-refresh"),
  adminLock: $("admin-lock"),
};

const state = {
  code: "",
  organiserToken: "",
  playerToken: "",
  view: null,
  seq: 0,
  // The server sends only events newer than the last seq, so the client keeps its own log.
  events: [],
  polling: false,
  pollTicket: 0,
  syncFailures: 0,
  area: null,
  fix: null,
  gpsNote: "",
  adminToken: "",
  adminTimer: null,
  adminSignature: "",
  screen: "",
  wakeLock: null,
  wakeLockPending: false,
  // Warnings: the count last announced, the service worker, and the push subscription, if any.
  lastAlertCount: 0,
  alertRegistration: null,
  pushSubscription: null,
};

// ------------------------------------------------------------------ transport

async function request(path, { method = "GET", body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = "Bearer " + token;

  const response = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const message =
      payload && payload.error && payload.error.message
        ? payload.error.message
        : "Request failed (" + response.status + ").";
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }

  return payload;
}

function post(path, body, token) {
  return request(path, { method: "POST", body: body === undefined ? {} : body, token });
}

function get(path, token) {
  return request(path, { method: "GET", token });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ------------------------------------------------------------------ screens

// A live hunt is useless if the phone sleeps. Keep the screen awake where the browser supports
// it; a refusal or an unsupported browser must never stop the game.
async function acquireWakeLock() {
  if (state.wakeLock || state.wakeLockPending) return;
  if (state.screen !== "game" || document.visibilityState !== "visible") return;
  if (!navigator.wakeLock || typeof navigator.wakeLock.request !== "function") return;

  state.wakeLockPending = true;
  try {
    const lock = await navigator.wakeLock.request("screen");
    if (state.screen !== "game" || document.visibilityState !== "visible") {
      void lock.release().catch(() => {});
      return;
    }
    state.wakeLock = lock;
    lock.addEventListener("release", () => {
      if (state.wakeLock === lock) state.wakeLock = null;
    });
  } catch {
    // Unsupported or refused wake locks are non-fatal.
  } finally {
    state.wakeLockPending = false;
  }
}

function releaseWakeLock() {
  const lock = state.wakeLock;
  state.wakeLock = null;
  if (lock) {
    try {
      void lock.release().catch(() => {});
    } catch {
      // The browser may already have released it.
    }
  }
}

function showScreen(target) {
  const screenName = target.id.replace(/^screen-/, "");
  const changed = state.screen !== screenName;
  state.screen = screenName;

  for (const screen of [
    els.home,
    els.lobby,
    els.game,
    els.end,
    els.adminLogin,
    els.adminPanel,
  ]) {
    screen.classList.toggle("hidden", screen !== target);
  }
  document.body.dataset.screen = screenName;

  if (changed) {
    if (screenName === "game") void acquireWakeLock();
    else releaseWakeLock();
  }
}

function setStatus(text, started) {
  els.status.textContent = text;
  els.status.classList.toggle("started", Boolean(started));
}

function setNote(element, text) {
  element.textContent = text;
}

// ------------------------------------------------------------------ location

let locationTracker = null;

function ensureLocationTracker() {
  if (locationTracker) return locationTracker;

  locationTracker = new LocationTracker({
    geolocation: navigator.geolocation,
    secureContext: window.isSecureContext !== false,
    onChange(fix) {
      state.fix = fix;
      state.gpsNote = "";
      renderLocationStatus();
    },
    onStatus({ message, fix }) {
      if (fix) state.fix = fix;
      state.gpsNote = message || "";
      renderLocationStatus();
    },
  });

  return locationTracker;
}

function renderLocationStatus() {
  if (!els.locationStatus) return;

  const fix = locationTracker ? locationTracker.current() : null;
  const status = locationTracker ? locationTracker.status : LOCATION_STATUS.Idle;
  const failed =
    status === LOCATION_STATUS.Denied ||
    status === LOCATION_STATUS.Unavailable ||
    status === LOCATION_STATUS.Timeout ||
    status === LOCATION_STATUS.Insecure ||
    status === LOCATION_STATUS.Unsupported;

  let text;
  if (fix) {
    text = "Location ready: " + describeLocationFix(fix) + ".";
  } else if (state.gpsNote) {
    text = state.gpsNote;
  } else {
    text = "Location is requested when you tap Join, Host or Playtest.";
  }

  els.locationStatus.textContent = text;
  els.locationStatus.classList.toggle("ok", Boolean(fix));
  els.locationStatus.classList.toggle("error", !fix && failed);
}

/**
 * Requests one real device fix and resolves to whether it is safe to enter a location game.
 * Called synchronously from a tap so iOS can show the permission prompt inside that gesture.
 */
async function startGeolocation() {
  const tracker = ensureLocationTracker();
  const result = await tracker.start();
  if (!result.ok) {
    state.gpsNote = result.message;
    renderLocationStatus();
    return false;
  }

  state.fix = result.fix || tracker.current();
  state.gpsNote = "";
  renderLocationStatus();
  return Boolean(state.fix);
}

function currentPosition() {
  const fix = locationTracker ? locationTracker.current() : null;
  if (!fix) return null;
  return { lat: fix.lat, lon: fix.lon, accuracy: fix.accuracy };
}

function stopLocation() {
  if (!locationTracker) return;
  locationTracker.stop();
  locationTracker = null;
  state.fix = null;
  state.gpsNote = "";
  renderLocationStatus();
}

function resumeLocation() {
  if (document.visibilityState === "hidden" || !locationTracker) return;
  locationTracker.resume();
}

// ------------------------------------------------------------------ polling

function renderConnection() {
  if (!els.gameConnection) return;
  const text = connectionStatus(state.syncFailures);
  // Only touch the text when it changes, so a live region does not announce the same line again.
  if (els.gameConnection.textContent !== text) {
    els.gameConnection.textContent = text;
  }
  els.gameConnection.classList.toggle("hidden", !text);
  els.gameConnection.classList.toggle("offline", state.syncFailures >= 3);
}

function stopPolling() {
  state.polling = false;
  state.pollTicket += 1;
  state.syncFailures = 0;
  renderConnection();
  stopLocation();
}

function startPolling() {
  if (state.polling) return;
  state.polling = true;
  const ticket = ++state.pollTicket;
  void pollLoop(ticket);
}

async function pollLoop(ticket) {
  try {
    while (state.polling && ticket === state.pollTicket) {
      const body = { code: state.code, lastSeq: state.seq, waitMs: 2000 };
      const position = currentPosition();
      if (position) body.position = position;

      let payload;
      try {
        payload = await post("/v1/sync", body, state.playerToken);
      } catch (error) {
        if (ticket !== state.pollTicket) return;
        if (error.status === 401) {
          stopPolling();
          showScreen(els.home);
          setStatus("Session ended");
          return;
        }
        state.syncFailures += 1;
        renderConnection();
        setNote(els.homeNote, error.message);
        await sleep(2000);
        continue;
      }

      if (ticket !== state.pollTicket) return;

      if (state.syncFailures !== 0) {
        state.syncFailures = 0;
        renderConnection();
      }

      const snapshot = payload && payload.snapshot;
      if (snapshot) {
        state.seq = snapshot.seq;
        state.events = mergeEventLog(state.events, snapshot.events);
        render(snapshot);
      }
    }
  } finally {
    if (ticket === state.pollTicket) state.polling = false;
  }
}

// ------------------------------------------------------------------ actions

async function onJoin() {
  const name = els.name.value.trim();
  const code = normaliseCode(els.code.value);

  if (!name) {
    setNote(els.homeNote, "Enter your name first.");
    return;
  }

  if (!isCompleteCode(code)) {
    setNote(els.homeNote, "Session codes are six characters.");
    return;
  }

  els.join.disabled = true;
  setStatus("Checking location...");

  // Called synchronously from the tap: iOS only shows the permission prompt inside a gesture.
  const allowed = await startGeolocation();
  if (!allowed) {
    setNote(els.homeNote, state.gpsNote);
    setStatus("Ready");
    els.join.disabled = false;
    return;
  }

  setStatus("Joining " + code + "...");

  try {
    const joined = await post("/v1/sessions/" + code + "/join", { name });
    state.code = code;
    state.playerToken = joined.playerToken;
    state.seq = 0;
    state.events = [];
    setNote(els.homeNote, "");
    setStatus("Online");
    showScreen(els.lobby);
    startPolling();
  } catch (error) {
    setNote(els.homeNote, error.message);
    setStatus("Ready");
  } finally {
    els.join.disabled = false;
  }
}

async function onHost() {
  const name = els.name.value.trim();
  if (!name) {
    setNote(els.homeNote, "Enter your name first.");
    return;
  }

  els.host.disabled = true;
  setStatus("Checking location...");

  const allowed = await startGeolocation();
  if (!allowed) {
    setNote(els.homeNote, state.gpsNote);
    setStatus("Ready");
    els.host.disabled = false;
    return;
  }

  setStatus("Creating a session...");

  try {
    const created = await post("/v1/sessions", {});
    const joined = await post("/v1/sessions/" + created.code + "/join", { name });

    state.code = created.code;
    state.organiserToken = created.organiserToken;
    state.playerToken = joined.playerToken;
    state.area = created.area;
    state.seq = 0;
    state.events = [];

    els.lobbyCode.textContent = created.code;
    els.start.classList.remove("hidden");
    setNote(els.homeNote, "");
    setStatus("Online");
    showScreen(els.lobby);
    startPolling();
  } catch (error) {
    setNote(els.homeNote, error.message);
    setStatus("Ready");
  } finally {
    els.host.disabled = false;
  }
}

async function onPlaytest() {
  const name = els.name.value.trim() || "Playtest";

  els.playtest.disabled = true;
  setStatus("Checking location...");

  // This is a real solo game against the real server. It is centred on the phone's actual
  // position so GPS, the map and the sync loop can be field-tested anywhere, not only inside the
  // Woodhouse Moor event area.
  const allowed = await startGeolocation();
  const position = currentPosition();
  if (!allowed || !position) {
    setStatus("Location needs attention");
    els.playtest.disabled = false;
    return;
  }

  setStatus("Creating solo playtest...");
  let created = null;

  try {
    created = await post("/v1/sessions", {
      config: {
        centreLat: position.lat,
        centreLon: position.lon,
        areaRadiusMetres: 300,
        durationSeconds: 1200,
        revealIntervalSeconds: 60,
        startingHunterCount: 0,
        boundaryStrikeLimit: 10,
      },
    });
    const joined = await post("/v1/sessions/" + created.code + "/join", { name });
    await post(
      "/v1/sessions/" + created.code + "/start",
      { practice: true },
      created.organiserToken
    );

    state.code = created.code;
    state.organiserToken = created.organiserToken;
    state.playerToken = joined.playerToken;
    state.area = created.area;
    state.seq = 0;
    state.events = [];
    state.view = null;

    setNote(els.homeNote, "");
    setNote(els.gameCaption, "Starting solo playtest...");
    setStatus("Solo playtest live", true);
    showScreen(els.game);
    startPolling();
  } catch (error) {
    if (created) {
      try {
        await post("/v1/sessions/" + created.code + "/end", {}, created.organiserToken);
      } catch {
        // Best effort: the original error is the useful one to show.
      }
    }
    setNote(els.homeNote, error.message);
    setStatus("Ready");
  } finally {
    els.playtest.disabled = false;
  }
}

async function onCheckLocation() {
  els.locationCheck.disabled = true;
  setStatus("Checking location...");
  const allowed = await startGeolocation();
  setStatus(allowed ? "Location ready" : "Location needs attention", allowed);
  els.locationCheck.disabled = false;
}

async function onStart() {
  if (!state.organiserToken) return;

  const players = state.view && state.view.players ? state.view.players.length : 0;
  if (players < 2) {
    setNote(els.lobbyNote, "A hunt needs at least two players.");
    return;
  }

  els.start.disabled = true;
  setNote(els.lobbyNote, "Starting...");

  try {
    await post("/v1/sessions/" + state.code + "/start", {}, state.organiserToken);
    setNote(els.lobbyNote, "Started.");
  } catch (error) {
    setNote(els.lobbyNote, error.message);
  } finally {
    els.start.disabled = false;
  }
}

async function onEnd() {
  if (state.organiserToken) {
    els.endButton.disabled = true;
    try {
      await post("/v1/sessions/" + state.code + "/end", {}, state.organiserToken);
    } catch (error) {
      setNote(els.gameCaption, error.message);
    } finally {
      els.endButton.disabled = false;
    }
    return;
  }

  leaveSession();
  setStatus("Left the game");
}

function leaveSession() {
  stopPolling();
  stopAdminPolling();
  state.code = "";
  state.organiserToken = "";
  state.playerToken = "";
  state.view = null;
  state.seq = 0;
  state.events = [];
  state.area = null;
  els.start.classList.add("hidden");
  els.lobbyPlayers.replaceChildren();
  els.events.replaceChildren();
  if (state.map) state.map.clear();
  setStatus("Ready");
  showScreen(els.home);
}

function onBack() {
  leaveSession();
  setNote(els.homeNote, "");
}

// ------------------------------------------------------------------ admin

function stopAdminPolling() {
  if (state.adminTimer !== null) {
    clearInterval(state.adminTimer);
    state.adminTimer = null;
  }
}

function startAdminPolling() {
  stopAdminPolling();
  state.adminTimer = setInterval(() => {
    void refreshAdminSessions();
  }, 5000);
}

function showAdminLogin(message) {
  stopAdminPolling();
  els.adminCode.value = "";
  setNote(els.adminLoginNote, message || "");
  setStatus("Admin");
  showScreen(els.adminLogin);
}

function showAdminPanel(note) {
  setNote(els.adminNote, note);
  setStatus("Admin");
  showScreen(els.adminPanel);
}

function lockAdmin(message) {
  state.adminToken = "";
  state.adminSignature = "";
  stopAdminPolling();
  els.adminSessions.replaceChildren();
  showAdminLogin(message);
}

function onAdminOpen() {
  if (state.adminToken) {
    showAdminPanel("Signed in.");
    void refreshAdminSessions();
    startAdminPolling();
    return;
  }
  showAdminLogin("");
}

async function onAdminUnlock() {
  const code = els.adminCode.value.trim();
  if (!code) {
    setNote(els.adminLoginNote, "Enter the admin code.");
    return;
  }

  els.adminUnlock.disabled = true;
  setNote(els.adminLoginNote, "Checking...");

  try {
    const result = await post("/v1/admin/login", { code });
    state.adminToken = result.adminToken;
    state.adminSignature = "";
    els.adminCode.value = "";
    setNote(els.adminLoginNote, "");
    showAdminPanel("Signed in. Create a game or manage the ones below.");
    await refreshAdminSessions();
    startAdminPolling();
  } catch (error) {
    setNote(els.adminLoginNote, error.message);
  } finally {
    els.adminUnlock.disabled = false;
  }
}

async function refreshAdminSessions() {
  if (!state.adminToken) return;

  try {
    const result = await get("/v1/admin/sessions", state.adminToken);
    renderAdminSessions(Array.isArray(result.sessions) ? result.sessions : []);
  } catch (error) {
    if (error.status === 401) {
      lockAdmin("Admin session expired. Enter the code again.");
      return;
    }
    setNote(els.adminNote, error.message);
  }
}

function renderAdminSessions(sessions) {
  const signature = JSON.stringify(sessions);
  if (signature === state.adminSignature) return;
  state.adminSignature = signature;

  els.adminSessions.replaceChildren();

  if (sessions.length === 0) {
    const item = document.createElement("li");
    item.textContent = "No games yet.";
    els.adminSessions.append(item);
    return;
  }

  for (const session of sessions) {
    const item = document.createElement("li");

    const head = document.createElement("div");
    head.className = "session-head";
    const code = document.createElement("span");
    code.className = "session-code";
    code.textContent = session.code;
    const meta = document.createElement("span");
    meta.className = "session-meta";
    meta.textContent = phaseLabel(session.phase) + " · " + countLabel(session.players, "player");
    head.append(code, meta);

    const actions = document.createElement("div");
    actions.className = "session-actions";

    if (session.phase === "lobby") {
      const start = document.createElement("button");
      start.textContent = "Start";
      start.disabled = session.players < 2;
      start.addEventListener("click", () => void onAdminAction(session.code, "start"));
      actions.append(start);
    }

    if (session.phase !== "ended") {
      const end = document.createElement("button");
      end.className = "ghost";
      end.textContent = "End";
      end.addEventListener("click", () => void onAdminAction(session.code, "end"));
      actions.append(end);
    }

    item.append(head, actions);
    els.adminSessions.append(item);
  }
}

function readSetting(input, fallback) {
  const value = Number.parseFloat(input.value);
  return Number.isFinite(value) ? value : fallback;
}

function collectAdminConfig() {
  return {
    durationSeconds: readSetting(els.adminDuration, 30) * 60,
    revealIntervalSeconds: readSetting(els.adminReveal, 120),
    areaRadiusMetres: readSetting(els.adminRadius, 280),
    captureRadiusMetres: readSetting(els.adminCapture, 12),
    startingHunterCount: readSetting(els.adminHunters, 0),
    centreLat: readSetting(els.adminLat, 53.8111),
    centreLon: readSetting(els.adminLon, -1.5611),
  };
}

function applyAdminPreset(id) {
  const preset = findAreaPreset(id);
  if (!preset) return;
  els.adminLat.value = String(preset.lat);
  els.adminLon.value = String(preset.lon);
  els.adminRadius.value = String(preset.radiusMetres);
}

function populateAdminPresets() {
  for (const preset of ADMIN_AREA_PRESETS) {
    const option = document.createElement("option");
    option.value = preset.id;
    option.textContent = preset.label;
    els.adminPreset.append(option);
  }
  els.adminPreset.addEventListener("change", () => applyAdminPreset(els.adminPreset.value));
}

async function onAdminCreate() {
  if (!state.adminToken) return;

  els.adminCreate.disabled = true;
  setNote(els.adminNote, "Creating a game...");

  try {
    const created = await post("/v1/admin/sessions", { config: collectAdminConfig() }, state.adminToken);
    state.adminSignature = "";
    await refreshAdminSessions();
    const minutes = Math.round(created.config.durationSeconds / 60);
    const radius = created.area ? created.area.radiusMetres : 0;
    setNote(
      els.adminNote,
      "Game " + created.code + " created for " + minutes + " min in a " + radius +
        " m area. Share that code so players can join."
    );
    startAdminPolling();
  } catch (error) {
    if (error.status === 401) {
      lockAdmin("Admin session expired. Enter the code again.");
      return;
    }
    setNote(els.adminNote, error.message);
  } finally {
    els.adminCreate.disabled = false;
  }
}

async function onAdminAction(code, action) {
  if (!state.adminToken) return;

  setNote(els.adminNote, (action === "start" ? "Starting " : "Ending ") + code + "...");

  try {
    await post("/v1/admin/sessions/" + code + "/" + action, {}, state.adminToken);
    state.adminSignature = "";
    await refreshAdminSessions();
    setNote(els.adminNote, (action === "start" ? "Started " : "Ended ") + code + ".");
  } catch (error) {
    if (error.status === 401) {
      lockAdmin("Admin session expired. Enter the code again.");
      return;
    }
    setNote(els.adminNote, error.message);
  }
}

function onAdminCancel() {
  stopAdminPolling();
  setNote(els.adminLoginNote, "");
  setStatus("Ready");
  showScreen(els.home);
}

function onAdminLock() {
  state.adminToken = "";
  state.adminSignature = "";
  stopAdminPolling();
  els.adminSessions.replaceChildren();
  els.adminCode.value = "";
  setNote(els.adminNote, "");
  setStatus("Ready");
  showScreen(els.home);
}

// ------------------------------------------------------------------ rendering

// ------------------------------------------------------------------ alerts

function base64UrlToBytes(value) {
  const normalised = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalised + "=".repeat((4 - (normalised.length % 4)) % 4);
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  return bytes;
}

function notificationsSupported() {
  return "Notification" in window && "serviceWorker" in navigator;
}

/** The worker that shows alerts and receives real push messages. Registered once per page. */
async function serviceWorkerRegistration() {
  if (state.alertRegistration) {
    return state.alertRegistration;
  }
  if (!("serviceWorker" in navigator)) {
    return null;
  }
  try {
    state.alertRegistration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  } catch {
    state.alertRegistration = null;
  }
  return state.alertRegistration;
}

/**
 * Asks for notification permission (which iOS only grants from a tap), then subscribes this
 * device to push so warnings still arrive when the game is not on screen.
 */
async function onEnableAlerts() {
  if (!notificationsSupported()) {
    els.alertEnable.textContent = "Alerts unavailable";
    return;
  }
  const registration = await serviceWorkerRegistration();
  if (!registration) {
    els.alertEnable.textContent = "Alerts unavailable";
    return;
  }
  let permission = Notification.permission;
  if (permission === "default") {
    permission = await Notification.requestPermission();
  }
  if (permission !== "granted") {
    els.alertEnable.textContent = "Alerts blocked";
    return;
  }
  await ensurePushSubscription();
  updateAlertControls();
}

async function ensurePushSubscription() {
  if (!notificationsSupported() || Notification.permission !== "granted") {
    return null;
  }
  const registration = await serviceWorkerRegistration();
  if (!registration || !registration.pushManager) {
    return null;
  }
  try {
    const config = await get("/v1/push/key");
    if (!config || !config.enabled || !config.publicKey) {
      return null;
    }
    const existing = await registration.pushManager.getSubscription();
    const subscription =
      existing ||
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64UrlToBytes(config.publicKey),
      }));
    if (state.playerToken && state.code) {
      await post(
        "/v1/push/subscribe",
        { code: state.code, subscription: subscription.toJSON() },
        state.playerToken
      );
    }
    state.pushSubscription = subscription;
    return subscription;
  } catch {
    return null;
  }
}

function updateAlertControls() {
  if (!els.alertEnable) {
    return;
  }
  const supported = notificationsSupported();
  const granted = supported && Notification.permission === "granted";
  const visible = supported && !granted && Boolean(state.code);
  els.alertEnable.classList.toggle("hidden", !visible);
  if (!visible) {
    return;
  }
  els.alertEnable.textContent = "Enable alerts";
  if (Notification.permission === "denied") {
    els.alertEnable.textContent = "Alerts blocked in settings";
  }
}

function vibrateAlert() {
  if (typeof navigator.vibrate !== "function") {
    return;
  }
  try {
    navigator.vibrate([180, 90, 180]);
  } catch {
    // Vibration is a nicety; a phone that refuses it still shows the banner.
  }
}

/**
 * Shows the warning on screen and, the first time the server raises a fresh one, hands it to the
 * notification system too. The server counts warnings, so repeats of the same warning stay quiet.
 */
function renderAlert(alert) {
  const text = alertText(alert);
  if (els.gameAlert) {
    els.gameAlert.classList.toggle("hidden", !text);
  }
  if (els.gameAlertDetail) {
    els.gameAlertDetail.textContent = alertDetail(alert);
  }

  const issued = Number(alert && alert.issuedCount) || 0;
  if (issued < state.lastAlertCount) {
    state.lastAlertCount = 0;
  }
  const fresh = isNewAlert(alert, state.lastAlertCount);
  state.lastAlertCount = Math.max(state.lastAlertCount, issued);
  if (!fresh) {
    return;
  }

  vibrateAlert();
  if (!document.hidden) {
    return;
  }
  if (!notificationsSupported() || Notification.permission !== "granted") {
    return;
  }
  const title = "A zombie is nearby!";
  const options = {
    body: alertDetail(alert),
    tag: "leodis-hunter-near",
    renotify: true,
    icon: "/play/icons/icon-192.png",
    data: { url: "/play" },
  };
  if (state.alertRegistration && state.alertRegistration.showNotification) {
    void state.alertRegistration.showNotification(title, options).catch(() => {});
    return;
  }
  try {
    new Notification(title, options);
  } catch {
    // iOS only shows notifications through a service worker, so nothing happens here.
  }
}


function render(snapshot) {
  state.view = snapshot;
  state.area = snapshot.area || state.area;

  if (snapshot.phase === "lobby") {
    renderLobby(snapshot);
    showScreen(els.lobby);
    return;
  }

  if (snapshot.phase === "running") {
    showScreen(els.game);
    renderGame(snapshot);
    if (state.map) state.map.resize();
    return;
  }

  renderGame(snapshot);
  renderEnd(snapshot);
  showScreen(els.end);
}

async function onShareInvite() {
  const code = normaliseCode(state.code || els.lobbyCode.textContent);
  if (!isCompleteCode(code)) return;

  const url = inviteUrl(window.location.origin, code);
  const text = "Join my Leodis: Outbreak hunt. Session code " + code + ".";

  // iOS Safari exposes the native share sheet; a desktop browser without it still gets a
  // copyable link rather than a dead button.
  if (navigator.share) {
    try {
      await navigator.share({ title: "Leodis: Outbreak", text, url });
      setNote(els.lobbyNote, "Invite shared.");
      return;
    } catch (error) {
      if (error && error.name === "AbortError") return;
    }
  }

  try {
    await navigator.clipboard.writeText(url);
    setNote(els.lobbyNote, "Invite link copied. Send it to a player.");
  } catch {
    setNote(els.lobbyNote, url);
  }
}

function renderLobby(snapshot) {
  els.lobbyCode.textContent = snapshot.code;

  if (els.lobbyPlayers.childElementCount !== snapshot.players.length) {
    els.lobbyPlayers.replaceChildren();
    for (const player of snapshot.players) {
      const item = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = player.name + (player.you ? " (you)" : "");
      if (player.you) name.className = "you";
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = roleLabel(player.role);
      item.append(name, tag);
      els.lobbyPlayers.append(item);
    }
  }

  const summary = summarisePlayers(snapshot.players);
  const enough = summary.total >= 2;
  const note = enough
    ? summary.total + " players ready." + (state.organiserToken ? " Start when everyone has joined." : "")
    : "A hunt needs at least two players. Share the code.";
  setNote(els.lobbyNote, note);

  if (state.organiserToken) {
    els.start.classList.toggle("hidden", snapshot.phase !== "lobby");
    els.start.disabled = !enough;
  }
}

function renderGame(snapshot) {
  els.gamePhase.textContent = phaseLabel(snapshot.phase);
  els.gameTimer.textContent = formatClock(snapshot.remainingSeconds);
  els.gameTimer.classList.toggle("urgent", snapshot.remainingSeconds <= 30 && snapshot.phase === "running");

  const you = snapshot.players.find((player) => player.you);
  els.gameRole.textContent = you ? "You are a " + roleLabel(you.role).toLowerCase() : "Spectating";

  renderAlert(snapshot.alert);
  updateAlertControls();

  renderMap(snapshot, you);
  renderEvents();

  setNote(
    els.gameCaption,
    positionCaption({
      you,
      gpsNote: state.gpsNote,
      secondsUntilNextReveal: snapshot.secondsUntilNextReveal,
    })
  );

  els.endButton.textContent = state.organiserToken ? "End session" : "Leave game";
}

function updateCompass(bearing) {
  if (!els.compassNeedle) return;
  const normalised = ((Number(bearing) || 0) % 360 + 360) % 360;
  els.compassNeedle.style.transform = "rotate(" + (-normalised) + "deg)";
  els.compassBearing.textContent = compassPoint(normalised) + " " + Math.round(normalised) + "\u00B0";
}

function ensureLeedsMap() {
  if (state.map) return state.map;

  state.map = createLeedsMap(els.map, {
    onStatus(status) {
      if (!els.mapLoading) return;
      if (status === "ready") {
        els.mapLoading.classList.add("hidden");
        return;
      }
      if (status === "unavailable") {
        els.mapLoading.textContent = "This browser cannot show the 3D Leeds map.";
      } else if (status === "error") {
        els.mapLoading.textContent = "The Leeds map could not load. Check your connection.";
      }
      els.mapLoading.classList.remove("hidden");
    },
    onBearing: updateCompass,
  });

  if (!state.map && els.mapLoading) {
    els.mapLoading.textContent = "This browser cannot show the 3D Leeds map.";
  }

  return state.map;
}

function renderMap(snapshot, you) {
  if (snapshot.phase !== "running") return;
  const map = ensureLeedsMap();
  if (!map) return;
  map.update(snapshot, you);
}

function renderEvents() {
  const lines = state.events.slice(-6).reverse().map((event) => formatClock(event.at) + "  " + event.message);

  if (lines.length === 0) {
    els.events.replaceChildren();
    return;
  }

  if (els.events.childElementCount !== lines.length) {
    els.events.replaceChildren();
    for (const line of lines) {
      const item = document.createElement("li");
      item.textContent = line;
      els.events.append(item);
    }
    return;
  }

  for (let i = 0; i < lines.length; i++) {
    els.events.children[i].textContent = lines[i];
  }
}

function renderEnd(snapshot) {
  els.endResult.textContent = outcomeLabel(snapshot.outcome);

  const summary = summarisePlayers(snapshot.players);
  els.endSummary.textContent =
    formatClock(snapshot.elapsedSeconds) +
    " played, " +
    countLabel(summary.hunters, "hunter") +
    ", " +
    countLabel(summary.runners, "runner") +
    " still free, " +
    countLabel(snapshot.revealsPublished, "reveal") +
    ".";

  const lines = awardLines(snapshot.awards);
  els.endAwards.replaceChildren(
    ...lines.map((line) => {
      const item = document.createElement("li");
      item.textContent = line;
      return item;
    })
  );
  els.endAwards.classList.toggle("hidden", lines.length === 0);
}

// ------------------------------------------------------------------ wiring

els.join.addEventListener("click", () => void onJoin());
els.host.addEventListener("click", () => void onHost());
els.playtest.addEventListener("click", () => void onPlaytest());
els.locationCheck.addEventListener("click", () => void onCheckLocation());
els.start.addEventListener("click", () => void onStart());
els.endButton.addEventListener("click", () => void onEnd());
els.leave.addEventListener("click", () => {
  leaveSession();
});
els.lobbyShare.addEventListener("click", () => void onShareInvite());
els.back.addEventListener("click", onBack);
els.code.addEventListener("input", () => {
  els.code.value = normaliseCode(els.code.value);
});

els.adminOpen.addEventListener("click", onAdminOpen);
els.adminUnlock.addEventListener("click", () => void onAdminUnlock());
els.adminCancel.addEventListener("click", onAdminCancel);
els.adminCreate.addEventListener("click", () => void onAdminCreate());
populateAdminPresets();
els.mapFollow.addEventListener("click", () => { if (state.map) state.map.followSelf(); });
els.mapRoute.addEventListener("click", () => { if (state.map) state.map.overview(); });
if (els.alertEnable) els.alertEnable.addEventListener("click", () => void onEnableAlerts());
els.adminRefresh.addEventListener("click", () => void refreshAdminSessions());
els.adminLock.addEventListener("click", onAdminLock);
els.adminCode.addEventListener("keydown", (event) => {
  if (event.key === "Enter") void onAdminUnlock();
});

function resumeWakeLock() {
  if (document.visibilityState === "visible" && state.screen === "game") {
    void acquireWakeLock();
  }
}

// iOS Safari can suspend or stop the geolocation watch when the page is backgrounded. Re-check
// and rebuild it whenever the page becomes visible again, and again on a normal window focus.
// The wake lock is released by the browser during the same suspension, so reacquire it too.
document.addEventListener("visibilitychange", resumeLocation);
document.addEventListener("visibilitychange", resumeWakeLock);
window.addEventListener("pageshow", resumeLocation);
window.addEventListener("pageshow", resumeWakeLock);
window.addEventListener("focus", resumeLocation);
window.addEventListener("focus", resumeWakeLock);

const invited = invitedCode(window.location.search);
if (invited) {
  els.code.value = invited;
  setNote(els.homeNote, "Invite loaded. Enter your name, then tap Join a game.");
}

renderLocationStatus();
showScreen(els.home);
// Registering early means a granted player gets alerts without another tap.
void serviceWorkerRegistration();
