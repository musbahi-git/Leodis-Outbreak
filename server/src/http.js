// HTTP surface for the game server.
//
// Plain JSON over HTTPS with one long-polling endpoint. No WebSocket dependency: Unity's
// UnityWebRequest handles this identically on iOS, Android and in the editor, which removes a
// whole class of plugin and networking problems on device.

import { readFile } from "node:fs/promises";
import { STATUS_CODES } from "node:http";
import { AdminAuth } from "./admin.js";
import { DEFAULT_ADMIN_CODE, MAX_SESSIONS } from "./config.js";
import { asRepository } from "./repository.js";
import { MAX_PLAYERS, PHASE, SessionError } from "./session.js";
import { isValidSessionCode } from "./tokens.js";
import { createPushDelivery } from "./pushalerts.js";
import { validateSubscription } from "./webpush.js";

const MAX_BODY_BYTES = 64 * 1024;
const MAX_WAIT_MS = 25000;
const SERVICE_NAME = "leodis-outbreak-server";
const SERVICE_VERSION = "1.0.0";

// The browser client is served from the same origin as the API, so there is no CORS setup and
// no second deployment. An explicit allowlist rather than a directory handler: nothing outside
// these files can ever be requested.
const STATIC_FILES = new Map([
  ["/play", ["public/index.html", "text/html; charset=utf-8"]],
  ["/play/index.html", ["public/index.html", "text/html; charset=utf-8"]],
  ["/play/manifest.webmanifest", ["public/manifest.webmanifest", "application/manifest+json; charset=utf-8"]],
  ["/play/icons/icon-192.png", ["public/icons/icon-192.png", "image/png"]],
  ["/play/icons/icon-512.png", ["public/icons/icon-512.png", "image/png"]],
  ["/play/icons/icon-maskable-512.png", ["public/icons/icon-maskable-512.png", "image/png"]],
  ["/play/icons/apple-touch-icon.png", ["public/icons/apple-touch-icon.png", "image/png"]],
  ["/play/app.js", ["public/app.js", "text/javascript; charset=utf-8"]],
  ["/play/core.js", ["public/core.js", "text/javascript; charset=utf-8"]],
  ["/play/location.js", ["public/location.js", "text/javascript; charset=utf-8"]],
  ["/play/leeds.js", ["public/leeds.js", "text/javascript; charset=utf-8"]],
  ["/play/leeds-route.js", ["public/leeds-route.js", "text/javascript; charset=utf-8"]],
  ["/play/leeds-map.js", ["public/leeds-map.js", "text/javascript; charset=utf-8"]],
  ["/play/vendor/maplibre-gl.js", ["public/vendor/maplibre-gl.js", "text/javascript; charset=utf-8"]],
  ["/play/vendor/maplibre-gl.css", ["public/vendor/maplibre-gl.css", "text/css; charset=utf-8"]],
  ["/play/vendor/maplibre-gl.LICENSE.txt", ["public/vendor/maplibre-gl.LICENSE.txt", "text/plain; charset=utf-8"]],
  // The service worker has to sit at the root to control /play itself, which is the URL players
  // are given. It shows the alerts the page asks for and opens the game when one is tapped.
  ["/sw.js", ["public/sw.js", "text/javascript; charset=utf-8"]],
]);

async function sendFile(res, relativePath, contentType) {
  const body = await readFile(new URL("../" + relativePath, import.meta.url));
  res.writeHead(200, {
    "content-type": contentType,
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-cache",
  });
  res.end(body);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-allow-methods": "GET, POST, OPTIONS",
  });
  res.end(body);
}

function sendText(res, status, text, contentType = "text/plain; charset=utf-8") {
  res.writeHead(status, {
    "content-type": contentType,
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(text),
    "access-control-allow-origin": "*",
  });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new SessionError(413, "body_too_large", "Request body is too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (text.trim().length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(new SessionError(400, "invalid_body", "Request body must be a JSON object."));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new SessionError(400, "invalid_json", "Request body is not valid JSON."));
      }
    });
    req.on("error", (error) => reject(error));
  });
}

function bearerToken(req) {
  const header = req.headers.authorization;
  if (typeof header !== "string") {
    return "";
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : "";
}

function requireBearer(req) {
  const token = bearerToken(req);
  if (!token) {
    throw new SessionError(401, "missing_token", "Send an Authorization: Bearer <token> header.");
  }
  return token;
}

/** Short HTML page so a deployment can be checked in a phone browser in one tap. */
function statusPage({ sessions, now }) {
  // Aggregate only. A session code is the only thing needed to join a private game and this
  // page is reachable by anyone with the URL, so codes must never be listed here.
  const byPhase = new Map();
  let totalPlayers = 0;
  for (const session of sessions) {
    const entry = byPhase.get(session.phase) ?? { sessions: 0, players: 0 };
    entry.sessions += 1;
    entry.players += session.players;
    totalPlayers += session.players;
    byPhase.set(session.phase, entry);
  }

  const rows = [...byPhase.entries()]
    .map(([phase, entry]) => `<tr><td>${phase}</td><td>${entry.sessions}</td><td>${entry.players}</td></tr>`)
    .join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Leodis: Outbreak server</title>
<style>
 body{margin:0;padding:24px;background:#0b1320;color:#e8eef7;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
 h1{font-size:22px;margin:0 0 4px} p{margin:0 0 16px;color:#9fb0c7}
 table{border-collapse:collapse;width:100%;max-width:560px} th,td{text-align:left;padding:6px 10px;border-bottom:1px solid #1e2b3d;font-variant-numeric:tabular-nums}
 th{color:#9fb0c7;font-weight:500;font-size:13px;text-transform:uppercase;letter-spacing:.06em}
 code{background:#141f30;padding:2px 6px;border-radius:4px}
</style></head>
<body><h1>Leodis: Outbreak server</h1>
<p>Online. ${sessions.length} active session${sessions.length === 1 ? "" : "s"}, ${totalPlayers} player${totalPlayers === 1 ? "" : "s"}.</p>
<table><thead><tr><th>Phase</th><th>Sessions</th><th>Players</th></tr></thead><tbody>${rows || '<tr><td colspan="3">No sessions yet.</td></tr>'}</tbody></table>
<p style="margin-top:16px">Play: <a href="/play" style="color:#84dbff">/play</a> &middot; Health: <code>/healthz</code> &middot; ${new Date(now).toISOString()}</p>
</body></html>`;
}

/**
 * Builds the request handler.
 * @param {object} options
 * @param {import("./store.js").SessionStore} options.store
 * @param {() => number} [options.now]
 * @param {(level: string, message: string, meta?: object) => void} [options.log]
 * @param {import("./admin.js").AdminAuth} [options.admin]
 * @param {{vapid: {publicKey: string, privateKey: string}|null, subject: string}} [options.push]
 */
export function createHandler({
  store,
  now = Date.now,
  log = () => {},
  admin = new AdminAuth({ code: DEFAULT_ADMIN_CODE, now }),
  push = { vapid: null, subject: "", fetchImpl: undefined },
}) {
  const startedAt = now();
  const repo = asRepository(store);
  const deliverProximityAlerts = createPushDelivery({
    vapid: push.vapid,
    subject: push.subject,
    fetchImpl: push.fetchImpl,
    log,
  });

  async function requireAdmin(req) {
    const token = requireBearer(req);
    if (!(await admin.authenticate(token, now()))) {
      throw new SessionError(
        401,
        "invalid_admin_token",
        "Admin authorisation has expired. Enter the code again."
      );
    }
  }

  async function route(req, res) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method ?? "GET";

    if (method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "authorization, content-type",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-max-age": "86400",
      });
      res.end();
      return;
    }

    if (method === "GET" && STATIC_FILES.has(path)) {
      const [file, contentType] = STATIC_FILES.get(path);
      await sendFile(res, file, contentType);
      return;
    }

    if (method === "GET" && (path === "/healthz" || path === "/health")) {
      // Liveness must not depend on the shared store. Render uses this endpoint
      // to decide whether to restart the process; a Redis outage should make
      // game routes return 503, not send every instance into a restart loop.
      let sessions = null;
      let readiness = "ok";
      try {
        sessions = await repo.count();
      } catch {
        readiness = "unavailable";
      }
      sendJson(res, 200, {
        ok: true,
        service: SERVICE_NAME,
        version: SERVICE_VERSION,
        uptimeSeconds: Math.round((now() - startedAt) / 1000),
        sessions,
        readiness,
        now: new Date(now()).toISOString(),
      });
      return;
    }

    if (method === "GET" && path === "/") {
      sendText(
        res,
        200,
        statusPage({ sessions: await repo.summary(now()), now: now() }),
        "text/html; charset=utf-8"
      );
      return;
    }

    // POST /v1/admin/login — exchange the server-side passcode for a short-lived admin token.
    if (method === "POST" && path === "/v1/admin/login") {
      const body = await readBody(req);
      const clientKey = req.socket?.remoteAddress ?? "unknown";
      const result = await admin.login(body.code, { now: now(), clientKey });
      if (!result.ok) {
        log("warn", "Admin sign-in failed", { reason: result.reason });
        if (result.reason === "rate_limited") {
          throw new SessionError(
            429,
            "too_many_attempts",
            "Too many attempts. Wait a minute and try again."
          );
        }
        throw new SessionError(401, "invalid_admin_code", "That admin code is not valid.");
      }
      sendJson(res, 200, {
        ok: true,
        adminToken: result.token,
        expiresInSeconds: result.expiresInSeconds,
      });
      return;
    }

    // GET /v1/admin/sessions — every open game, including its code, for the admin panel.
    if (method === "GET" && path === "/v1/admin/sessions") {
      await requireAdmin(req);
      sendJson(res, 200, { ok: true, sessions: await repo.summary(now()) });
      return;
    }

    // POST /v1/admin/sessions — create a game without joining it as a player.
    if (method === "POST" && path === "/v1/admin/sessions") {
      await requireAdmin(req);
      if ((await repo.count()) >= MAX_SESSIONS) {
        throw new SessionError(503, "server_busy", "Too many sessions are open. Try later.");
      }
      const body = await readBody(req);
      const { session } = await repo.create({ config: body.config, now: now() });
      log("info", "Admin created session", { code: session.code });
      sendJson(res, 201, {
        ok: true,
        code: session.code,
        config: session.appliedConfig(),
        area: {
          centerLat: session.config.centreLat,
          centerLon: session.config.centreLon,
          radiusMetres: session.config.areaRadiusMetres,
        },
        maxPlayers: MAX_PLAYERS,
      });
      return;
    }

    // POST /v1/admin/sessions/:code/start|end — run a game from the admin panel.
    const adminSessionMatch = /^\/v1\/admin\/sessions\/([A-Za-z0-9]+)\/(start|end)$/.exec(path);
    if (adminSessionMatch) {
      await requireAdmin(req);
      const code = adminSessionMatch[1].toUpperCase();
      const action = adminSessionMatch[2];
      if (!isValidSessionCode(code)) {
        throw new SessionError(400, "invalid_code", "Session codes are six characters.");
      }
      const body = await readBody(req);

      if (action === "start") {
        const { result } = await repo.mutate(code, (session) => {
          const applied = session.start({ config: body.config, now: now() });
          return { code: session.code, config: applied, players: session.playerCount };
        });
        log("info", "Admin started session", { code: result.code, players: result.players });
        sendJson(res, 200, { ok: true, code: result.code, config: result.config });
        return;
      }

      const { result } = await repo.mutate(code, (session) => {
        session.end({ now: now() });
        return { code: session.code, phase: session.phase };
      });
      log("info", "Admin ended session", { code: result.code });
      sendJson(res, 200, { ok: true, code: result.code, phase: result.phase });
      return;
    }

    // POST /v1/sessions — create a lobby, returns the organiser token.
    if (method === "POST" && path === "/v1/sessions") {
      if ((await repo.count()) >= MAX_SESSIONS) {
        throw new SessionError(503, "server_busy", "Too many sessions are open. Try later.");
      }
      const body = await readBody(req);
      const { session, organiserToken } = await repo.create({ config: body.config, now: now() });
      log("info", "Session created", { code: session.code });
      sendJson(res, 201, {
        ok: true,
        code: session.code,
        organiserToken,
        config: session.appliedConfig(),
        area: {
          centerLat: session.config.centreLat,
          centerLon: session.config.centreLon,
          radiusMetres: session.config.areaRadiusMetres,
        },
        maxPlayers: MAX_PLAYERS,
      });
      return;
    }

    const sessionMatch = /^\/v1\/sessions\/([A-Za-z0-9]+)(?:\/(join|start|rematch|end|announce))?$/.exec(path);
    if (sessionMatch) {
      const code = sessionMatch[1].toUpperCase();
      const action = sessionMatch[2] ?? "";
      if (!isValidSessionCode(code)) {
        throw new SessionError(400, "invalid_code", "Session codes are six characters.");
      }
      if (method === "GET" && action === "") {
        const session = await repo.read(code);
        sendJson(res, 200, {
          ok: true,
          code: session.code,
          phase: session.phase,
          playerCount: session.playerCount,
          maxPlayers: MAX_PLAYERS,
          area: {
            centerLat: session.config.centreLat,
            centerLon: session.config.centreLon,
            radiusMetres: session.config.areaRadiusMetres,
          },
          config: session.appliedConfig(),
        });
        return;
      }

      if (method === "POST" && action === "join") {
        const body = await readBody(req);
        const { result } = await repo.mutate(code, (session) => {
          const { player, token } = session.join({ name: body.name, now: now() });
          return {
            code: session.code,
            playerId: player.id,
            playerToken: token,
            name: player.name,
            phase: session.phase,
          };
        });
        log("info", "Player joined", { code: result.code, player: result.playerId });
        sendJson(res, 201, {
          ok: true,
          code: result.code,
          playerId: result.playerId,
          playerToken: result.playerToken,
          name: result.name,
          phase: result.phase,
        });
        return;
      }

      if (method === "POST" && action === "start") {
        const token = requireBearer(req);
        const body = await readBody(req);
        const { result } = await repo.mutate(code, (session) => {
          if (!session.authenticateOrganiser(token)) {
            throw new SessionError(
              403,
              "not_organiser",
              "Only the organiser can start this session."
            );
          }
          const applied = session.start({
            config: body.config,
            now: now(),
            practice: body.practice === true,
          });
          return { code: session.code, config: applied, players: session.playerCount };
        });
        log("info", "Session started", { code: result.code, players: result.players });
        sendJson(res, 200, { ok: true, code: result.code, config: result.config });
        return;
      }

      if (method === "POST" && action === "rematch") {
        const token = requireBearer(req);
        const { result } = await repo.mutate(code, (session) => {
          if (!session.authenticatePlayer(token)) {
            throw new SessionError(
              401,
              "invalid_token",
              "That player token is not valid for this session."
            );
          }
          const applied = session.rematch({ now: now() });
          return { code: session.code, config: applied, players: session.playerCount };
        });
        log("info", "Session rematched", { code: result.code, players: result.players });
        sendJson(res, 200, { ok: true, code: result.code, config: result.config });
        return;
      }

      if (method === "POST" && action === "end") {
        const token = requireBearer(req);
        const { result } = await repo.mutate(code, (session) => {
          if (!session.authenticateOrganiser(token)) {
            throw new SessionError(
              403,
              "not_organiser",
              "Only the organiser can end this session."
            );
          }
          session.end({ now: now() });
          return { code: session.code, phase: session.phase };
        });
        sendJson(res, 200, { ok: true, code: result.code, phase: result.phase });
        return;
      }

      if (method === "POST" && action === "announce") {
        const token = requireBearer(req);
        const body = await readBody(req);
        const message =
          typeof body.message === "string" ? body.message.trim().slice(0, 200) : "";
        await repo.mutate(code, (session) => {
          if (!session.authenticateOrganiser(token)) {
            throw new SessionError(403, "not_organiser", "Only the organiser can broadcast.");
          }
          if (message.length === 0) {
            throw new SessionError(400, "empty_message", "Send a message to broadcast.");
          }
          session.addEvent("announce", message, now());
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      throw new SessionError(405, "method_not_allowed", `Cannot ${method} ${path}.`);
    }

    // GET /v1/push/key: the public half of the key that signs alert deliveries. Public by
    // design - a browser needs it before it can subscribe, and it proves nothing secret.
    if (method === "GET" && path === "/v1/push/key") {
      sendJson(res, 200, {
        ok: true,
        enabled: Boolean(push.vapid),
        publicKey: push.vapid ? push.vapid.publicKey : "",
        subject: push.subject ?? "",
      });
      return;
    }

    if (
      method === "POST" &&
      (path === "/v1/push/subscribe" || path === "/v1/push/unsubscribe")
    ) {
      const token = requireBearer(req);
      const body = await readBody(req);
      const code = typeof body.code === "string" ? body.code.toUpperCase() : "";
      if (!isValidSessionCode(code)) {
        throw new SessionError(400, "invalid_code", "Send the six-character session code.");
      }
      if (path === "/v1/push/unsubscribe") {
        await repo.mutate(code, (session) => {
          const player = session.authenticatePlayer(token);
          if (!player) {
            throw new SessionError(
              401,
              "invalid_token",
              "That player token is not valid for this session."
            );
          }
          session.forgetPushSubscription(player.id);
        });
        sendJson(res, 200, { ok: true, subscribed: false });
        return;
      }

      if (!push.vapid) {
        throw new SessionError(
          503,
          "push_unavailable",
          "Push alerts are not configured on this server."
        );
      }
      let subscription;
      try {
        subscription = validateSubscription(body.subscription);
      } catch (error) {
        throw new SessionError(400, "invalid_subscription", error.message);
      }
      const { result } = await repo.mutate(code, (session) => {
        const player = session.authenticatePlayer(token);
        if (!player) {
          throw new SessionError(
            401,
            "invalid_token",
            "That player token is not valid for this session."
          );
        }
        session.setPushSubscription(player, subscription, now());
        return { code: session.code, playerId: player.id };
      });
      log("info", "Push subscription stored", { code: result.code, player: result.playerId });
      sendJson(res, 200, { ok: true, subscribed: true });
      return;
    }

    // POST /v1/sync — the per-player game loop call. Long-polls when nothing has changed.
    if (method === "POST" && path === "/v1/sync") {
      const token = requireBearer(req);
      const body = await readBody(req);

      const code =
        typeof body.code === "string" ? body.code.toUpperCase() : "";
      if (!isValidSessionCode(code)) {
        throw new SessionError(400, "invalid_code", "Send the six-character session code.");
      }
      const sinceSeq = Number.isFinite(Number(body.lastSeq)) ? Number(body.lastSeq) : 0;
      const requestedWait = Number(body.waitMs);
      const waitMs = Number.isFinite(requestedWait)
        ? Math.min(MAX_WAIT_MS, Math.max(0, Math.floor(requestedWait)))
        : 0;

      // The first mutation applies the request, commits heartbeat/position/action
      // state, and decides whether this call can answer immediately. Building a
      // snapshot is itself a mutation (proximity alerts are recorded there), so
      // it stays inside this lock and is committed before the response leaves.
      const first = await repo.mutate(code, (session) => {
        const player = session.authenticatePlayer(token);
        if (!player) {
          throw new SessionError(
            401,
            "invalid_token",
            "That player token is not valid for this session."
          );
        }

        const nowMs = now();
        session.heartbeat(player, nowMs);

        let positionStatus = null;
        if (body.position && typeof body.position === "object") {
          positionStatus = session.updatePosition({
            player,
            lat: Number(body.position.lat),
            lon: Number(body.position.lon),
            accuracy: body.position.accuracy === undefined ? null : Number(body.position.accuracy),
            now: nowMs,
          });
        }

        let actionStatus = null;
        if (body.action && typeof body.action === "object") {
          if (body.action.type === "tag") {
            actionStatus = session.tag({
              player,
              targetId: String(body.action.targetId ?? ""),
              now: nowMs,
            });
          } else {
            actionStatus = { ok: false, reason: "unknown_action" };
          }
        }

        let rangeStatus = null;
        if (body.range && typeof body.range === "object") {
          rangeStatus = session.reportRange({
            player,
            peerId: typeof body.range.peerId === "string" ? body.range.peerId : "",
            distanceMetres: Number(body.range.distanceMetres),
            now: nowMs,
          });
        }

        let rangingStatus = null;
        if (body.ranging && typeof body.ranging === "object") {
          rangingStatus = session.requestRanging({
            player,
            peerId: typeof body.ranging.peerId === "string" ? body.ranging.peerId : "",
            token: typeof body.ranging.token === "string" ? body.ranging.token : "",
            now: nowMs,
          });
        }

        const changedNow = session.seq > sinceSeq;
        if (!changedNow && waitMs > 0) {
          return {
            playerId: player.id,
            needsWait: true,
            waitMs,
            positionStatus,
            actionStatus,
            rangeStatus,
            rangingStatus,
          };
        }

        const viewNow = now();
        return {
          playerId: player.id,
          needsWait: false,
          positionStatus,
          actionStatus,
          rangeStatus,
          rangingStatus,
          snapshot: session.snapshotFor({ playerId: player.id, sinceSeq, now: viewNow }),
          deliveries: session.rangingDeliveriesFor(player, viewNow),
          pending: session.pendingRangingRequests(player, viewNow),
          reset: sinceSeq > session.seq,
        };
      });

      let answer = first.result;
      let alertSession = first.session;
      if (answer.needsWait) {
        const waited = await repo.waitForSeq(code, sinceSeq, answer.waitMs);
        const final = await repo.mutate(code, (session) => {
          const player = session.authenticatePlayer(token);
          if (!player) {
            throw new SessionError(
              401,
              "invalid_token",
              "That player token is not valid for this session."
            );
          }
          const viewNow = now();
          return {
            playerId: player.id,
            snapshot: session.snapshotFor({ playerId: player.id, sinceSeq, now: viewNow }),
            deliveries: session.rangingDeliveriesFor(player, viewNow),
            pending: session.pendingRangingRequests(player, viewNow),
            reset: Boolean(waited.reset || sinceSeq > session.seq),
          };
        });
        answer = { ...answer, ...final.result };
        alertSession = final.session;
      }

      const response = {
        ok: true,
        unchanged: answer.snapshot.seq <= sinceSeq,
        positionStatus: answer.positionStatus,
        actionStatus: answer.actionStatus,
        ranging: {
          status: answer.rangingStatus,
          measurement: answer.rangeStatus,
          deliveries: answer.deliveries,
          pending: answer.pending,
        },
        snapshot: answer.snapshot,
      };
      if (answer.reset) {
        response.reset = true;
      }
      sendJson(res, 200, response);
      // The answer is already on its way; warnings raised while building it go out as push.
      deliverProximityAlerts(alertSession);
      return;
    }

    throw new SessionError(404, "not_found", `No route for ${method} ${path}.`);
  }

  return async function handler(req, res) {
    const started = now();
    try {
      await route(req, res);
    } catch (error) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (error instanceof SessionError) {
        sendJson(res, error.statusCode, {
          ok: false,
          error: { code: error.code, message: error.message },
        });
      } else {
        log("error", "Unhandled request error", { error: String(error && error.stack ? error.stack : error) });
        sendJson(res, 500, {
          ok: false,
          error: { code: "internal_error", message: "Something went wrong on the server." },
        });
      }
    } finally {
      const duration = now() - started;
      const status = res.statusCode || 0;
      if (!String(req.url ?? "").startsWith("/healthz")) {
        log("info", `${req.method} ${req.url} ${status} ${duration}ms`, {
          status: status || STATUS_CODES[status],
        });
      }
    }
  };
}
