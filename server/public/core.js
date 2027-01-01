// Pure helpers shared by the browser client and its unit tests. No DOM, no network, so this
// file can be imported by Node's test runner unchanged.

/** Formats seconds as M:SS, matching the in-game clock. */
export function formatClock(totalSeconds) {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return minutes + ":" + String(seconds).padStart(2, "0");
}

/**
 * Projects a coordinate to metres east/north of an origin. The same formula as
 * server/src/geo.js; a test asserts the two agree so they cannot drift.
 */
export function toLocalMetres(originLat, originLon, latitude, longitude) {
  const degreesToRadians = Math.PI / 180;
  const earthRadiusMetres = 6371008.8;
  const originRadians = originLat * degreesToRadians;
  const x = (longitude - originLon) * degreesToRadians * earthRadiusMetres * Math.cos(originRadians);
  const y = (latitude - originLat) * degreesToRadians * earthRadiusMetres;
  return { x, y };
}

/** Converts local metres into a -1..1 box for the SVG map, clamped to the edge. */
export function toMapPoint(x, y, radiusMetres) {
  const radius = radiusMetres > 0 ? radiusMetres : 1;
  const clamp = (value) => {
    const scaled = Math.max(-1, Math.min(1, value / radius));
    // Avoid handing -0 to CSS transforms, which stringifies as "-0" and is easy to misread.
    return scaled === 0 ? 0 : scaled;
  };
  return { mx: clamp(x), my: clamp(-y) };
}

export function roleLabel(role) {
  if (role === "hunter") return "Hunter";
  if (role === "runner") return "Runner";
  return "Spectator";
}

export function phaseLabel(phase) {
  if (phase === "running") return "Hunt in progress";
  if (phase === "ended") return "Session over";
  return "Lobby";
}

/**
 * The line beside the clock while syncs are failing. One failure is enough to say
 * so; by the third the player should assume the phone has lost its connection.
 */
export function connectionStatus(failures) {
  const count = Math.max(0, Math.floor(Number(failures) || 0));
  if (count <= 0) return "";
  if (count < 3) return "Reconnecting...";
  return "Connection lost. Retrying...";
}

export function outcomeLabel(outcome) {
  if (outcome === "runnersSurvived") return "Runners survived";
  if (outcome === "allRunnersCaptured") return "Hunters win";
  if (outcome === "aborted") return "Session ended";
  return "In progress";
}

/** How fresh a player's dot is, for the caption under the map. */
export function describePosition(player) {
  if (!player || !player.hasPosition) return "position hidden";
  if (player.positionIsLive) return "live";
  const age = Math.max(0, Math.round(player.positionAgeSeconds || 0));
  return age <= 1 ? "revealed just now" : "revealed " + age + " s ago";
}

/**
 * The line under the map. A live position from the server outranks a GPS note: permission may
 * have been denied and then granted again, and the note would otherwise stay on screen while
 * the dot is visibly moving.
 */
export function positionCaption({ you, gpsNote, secondsUntilNextReveal }) {
  const parts = [];
  if (you) parts.push("Your position: " + describePosition(you));
  if (gpsNote && !(you && you.positionIsLive)) parts.push(gpsNote);
  if (secondsUntilNextReveal > 0) {
    parts.push("Next reveal in " + Math.ceil(secondsUntilNextReveal) + "\u00A0s.");
  }
  return parts.join(" ");
}

/**
 * Trophy lines for the results screen. The server decides the winners; this only formats
 * them, and leaves out a trophy nobody earned rather than printing an empty name.
 */
export function awardLines(awards) {
  const lines = [];
  if (!awards) return lines;

  if (awards.bestZombie) {
    const captures = Math.max(0, Math.round(awards.bestZombieCaptures || 0));
    lines.push(
      "Best zombie: " + awards.bestZombie + " (" + countLabel(captures, "catch", "catches") + ")"
    );
  }
  if (awards.lastSurvivor) {
    lines.push("Last survivor: " + awards.lastSurvivor);
  } else if (awards.survivors) {
    lines.push("Survivors: " + awards.survivors);
  }
  return lines;
}

/** Counts non-eliminated players by role, for the lobby and HUD. */
export function summarisePlayers(players) {
  const summary = { runners: 0, hunters: 0, out: 0, total: 0 };
  for (const player of players || []) {
    summary.total += 1;
    if (player.state === "out") {
      summary.out += 1;
    } else if (player.role === "hunter") {
      summary.hunters += 1;
    } else {
      summary.runners += 1;
    }
  }
  return summary;
}

/** "1 hunter", "2 hunters": avoids the "1 runners" that plain concatenation produces. */
export function countLabel(count, singular, plural = singular + "s") {
  const value = Number.isFinite(count) ? count : 0;
  return value + " " + (value === 1 ? singular : plural);
}

/**
 * Folds a snapshot's event delta into the log the player is reading. The server only sends
 * events newer than the last seq, so without this the log empties on the next poll.
 */
export function mergeEventLog(existing, incoming, limit = 40) {
  const merged = Array.isArray(existing) ? existing.slice() : [];
  const seen = new Set(merged.map((event) => event.seq));

  for (const event of Array.isArray(incoming) ? incoming : []) {
    if (seen.has(event.seq)) continue;
    seen.add(event.seq);
    merged.push(event);
  }

  merged.sort((a, b) => a.seq - b.seq);
  if (merged.length > limit) {
    merged.splice(0, merged.length - limit);
  }

  return merged;
}

/** Six-character codes only, upper case, as the server expects. */
export function normaliseCode(value) {
  return String(value || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6);
}

export function isCompleteCode(value) {
  return normaliseCode(value).length === 6;
}

/** A link a host can share so a player lands on /play with the session code filled in. */
export function inviteUrl(origin, code) {
  const base = String(origin || "").replace(/\/+$/, "");
  return base + "/play?code=" + encodeURIComponent(normaliseCode(code));
}

/** Reads the code from an invite link, ignoring anything malformed or incomplete. */
export function invitedCode(search) {
  const code = normaliseCode(new URLSearchParams(search || "").get("code"));
  return isCompleteCode(code) ? code : "";
}

/**
 * The warning a hunted player should see, built from the server's alert. Returns an empty string
 * when no hunter is close, so callers can hide the banner by testing the text rather than
 * reaching into the alert shape themselves.
 */
export function alertDetail(alert) {
  if (!alert || !alert.hunterNear) {
    return "";
  }
  const metres = Math.max(0, Math.round(Number(alert.distanceMetres) || 0));
  const name = typeof alert.hunterName === "string" ? alert.hunterName.trim() : "";
  return name ? name + " is " + metres + " m away." : "A zombie is " + metres + " m away.";
}

/** The one-line warning: the headline the brief asks for, then who is close and how close. */
export function alertText(alert) {
  const detail = alertDetail(alert);
  return detail ? "A zombie is nearby! " + detail : "";
}

/**
 * True when the snapshot carries an alert the player has not been told about yet. The server
 * counts warnings, so a repeated sync of the same warning stays quiet.
 */
export function isNewAlert(alert, lastIssuedCount) {
  if (!alert || !alert.hunterNear) {
    return false;
  }
  const issued = Number(alert.issuedCount) || 0;
  return issued > (Number(lastIssuedCount) || 0);
}