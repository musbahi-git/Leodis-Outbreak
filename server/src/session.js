// One session: lobby, running game and results.
//
// This class is the only place that knows a runner's true position. Everything that leaves it
// goes through `snapshotFor`, which applies the visibility rules:
//   * your own position is always live;
//   * hunters are public and live;
//   * other runners are visible only at the position of the last reveal.

import { normaliseConfig, publicConfig } from "./config.js";
import { distanceMetres, isFiniteNumber, isValidLatitude, isValidLongitude, roundCoord, roundSeconds } from "./geo.js";
import { createPlayerId, createToken, hashToken, tokenMatches } from "./tokens.js";

export const PHASE = Object.freeze({
  Lobby: "lobby",
  Running: "running",
  Ended: "ended",
});

export const OUTCOME = Object.freeze({
  Undecided: "undecided",
  RunnersSurvived: "runnersSurvived",
  AllRunnersCaptured: "allRunnersCaptured",
  Aborted: "aborted",
});

export const PLAYER_STATE = Object.freeze({
  /** In play. */
  Active: "active",
  /** Was a runner, was caught, now hunts. */
  Converted: "converted",
  /** Eliminated: left the play area or was removed by the organiser. */
  Out: "out",
});

export const ROLE = Object.freeze({
  Runner: "runner",
  Hunter: "hunter",
});

export const MAX_PLAYERS = 300;
const MAX_NAME_LENGTH = 24;
const MAX_STORED_EVENTS = 200;
const EVENTS_PER_SNAPSHOT = 40;

/**
 * Phone-to-phone ranging, used to measure the true distance between two players
 * with the ultra-wideband radios they already carry. The server never sees a
 * measurement; it only relays the session tokens that let two phones range each
 * other, and it refuses to relay them unless it can see the pair is close enough
 * for the radio to be worth starting.
 */
export const RANGING = Object.freeze({
  /**
   * How far apart two players may be, on their reported GPS, and still have
   * their tokens relayed. A relayed token tells each phone that the other is
   * nearby, which is information this game otherwise hides, so the gate stays
   * inside the distance where the two players could already see each other. It
   * still leaves room for the session to establish before a capture at 12 m.
   */
  MaxSeparationMetres: 20,
  /** How long an unanswered offer stands before it is forgotten. */
  OfferLifetimeMs: 30000,
  /** Ceiling on a discovery token; real ones are a few dozen bytes of base64. */
  MaxTokenLength: 512,
  /** Deliveries held per player. More than a couple is a client misbehaving. */
  MaxDeliveries: 4,
  /**
   * How long a measured distance counts as current. A phone reports its range
   * about once a second, so anything older than a few seconds describes a
   * moment that has passed.
   */
  MeasurementFreshMs: 3000,
  /**
   * Slack allowed on a measured distance when deciding a capture, covering the
   * radio's own noise and the timing gap between the two reports.
   */
  CaptureToleranceMetres: 1.5,
  /**
   * How far apart two phones' measurements of the same gap may be before the
   * pair is treated as unmeasured. Beyond this something is wrong — a spoofed
   * reading, or one phone ranging a different target — and the safe answer is
   * to fall back to GPS rather than believe either of them.
   */
  MaxDisagreementMetres: 5,
  /** Sanity ceiling on a reported distance; nothing in this game is 100 m apart and paired. */
  MaxRangeMetres: 100,
});
/**
 * "A zombie is nearly here" warnings for the hunted.
 *
 * The gap is measured on the server from positions it already holds, so the warning cannot be
 * worked out from anything a client could fake and every phone hears about the same hunter at
 * the same moment. Hunters are public in this game, so the warning reveals nothing a player
 * could not already read off the map.
 */
export const PROXIMITY = Object.freeze({
  /** A hunter inside this radius counts as nearby. */
  AlertMetres: 60,
  /**
   * One warning per player per cooldown, however often that player syncs. The hunted still see
   * `hunterNear` while a hunter stays close; the cooldown only paces the notification itself.
   */
  CooldownMs: 30000,
});

/** Position broadcasts to other clients are capped to this cadence. */
const POSITION_BROADCAST_INTERVAL_MS = 800;
/** A hunter counts as "moved" for broadcast purposes past this distance. */
const POSITION_BROADCAST_METRES = 2;

export class SessionError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function sanitiseName(rawName) {
  const text = typeof rawName === "string" ? rawName : "";
  // Strip control characters, collapse whitespace and cap the length.
  const cleaned = text
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME_LENGTH);
  return cleaned;
}

function defaultRng() {
  return Math.random();
}

export class Session {
  /**
   * @param {object} options
   * @param {string} options.code human-friendly join code
   * @param {number} options.now epoch milliseconds
   * @param {object} [options.config] organiser config, defaults applied
   * @param {string} [options.organiserToken] plaintext token, hashed on the way in
   */
  constructor({ code, now, config, organiserToken }) {
    this.code = code;
    this.createdAt = now;
    this.updatedAt = now;
    this.phase = PHASE.Lobby;
    this.outcome = OUTCOME.Undecided;
    this.config = normaliseConfig(config);
    this.organiserTokenHash = organiserToken ? hashToken(organiserToken) : "";
    this.seq = 0;
    this.events = [];
    this.players = new Map();
    this.revealsPublished = 0;
    this.startedAt = 0;
    this.endedAt = 0;
    this.nextRevealAt = 0;
    this.lastPositionBroadcastAt = 0;
    this.ranging = new Map();
    this.rangingDeliveries = new Map();
    this.ranges = new Map();
    this._waiters = new Set();
    this._connectedCountHint = 0;
    /** Warnings raised since the transport last collected them, for push delivery. */
    this.alertQueue = [];
  }

  // ------------------------------------------------------------------ helpers

  get playerCount() {
    return this.players.size;
  }

  get isRunning() {
    return this.phase === PHASE.Running;
  }

  get isEnded() {
    return this.phase === PHASE.Ended;
  }

  elapsedSeconds(now) {
    if (!this.startedAt) {
      return 0;
    }
    const end = this.endedAt || now;
    return Math.max(0, (end - this.startedAt) / 1000);
  }

  addEvent(type, message, now) {
    this.seq += 1;
    const event = {
      seq: this.seq,
      at: now,
      type,
      message,
    };
    this.events.push(event);
    if (this.events.length > MAX_STORED_EVENTS) {
      this.events.splice(0, this.events.length - MAX_STORED_EVENTS);
    }
    this.updatedAt = now;
    this._resolveWaiters();
    return event;
  }

  /** Marks state changed without adding a user-visible event. */
  bump(now) {
    this.seq += 1;
    this.updatedAt = now;
    this._resolveWaiters();
  }

  waitForChange(sinceSeq, timeoutMs) {
    if (this.seq > sinceSeq || timeoutMs <= 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const waiter = { sinceSeq, resolve, timer: null };
      waiter.timer = setTimeout(() => {
        this._waiters.delete(waiter);
        resolve();
      }, timeoutMs);
      this._waiters.add(waiter);
    });
  }

  _resolveWaiters() {
    if (this._waiters.size === 0) {
      return;
    }
    for (const waiter of [...this._waiters]) {
      if (this.seq > waiter.sinceSeq) {
        clearTimeout(waiter.timer);
        this._waiters.delete(waiter);
        waiter.resolve();
      }
    }
  }

  releaseWaiters() {
    for (const waiter of [...this._waiters]) {
      clearTimeout(waiter.timer);
      this._waiters.delete(waiter);
      waiter.resolve();
    }
  }

  playerById(playerId) {
    return this.players.get(playerId) ?? null;
  }

  authenticatePlayer(token) {
    for (const player of this.players.values()) {
      if (tokenMatches(token, player.tokenHash)) {
        return player;
      }
    }
    return null;
  }

  authenticateOrganiser(token) {
    return tokenMatches(token, this.organiserTokenHash);
  }

  positionIsFresh(player, now) {
    if (!player.positionAt) {
      return false;
    }
    return now - player.positionAt <= this.config.stalePositionSeconds * 1000;
  }

  // ------------------------------------------------------------------ membership

  join({ name, now }) {
    if (this.phase !== PHASE.Lobby) {
      throw new SessionError(409, "not_in_lobby", "This session has already started.");
    }
    if (this.players.size >= MAX_PLAYERS) {
      throw new SessionError(409, "session_full", "This session is full.");
    }

    const displayName = sanitiseName(name);
    if (displayName.length < 1) {
      throw new SessionError(400, "invalid_name", "Enter a name of 1 to 24 characters.");
    }

    const duplicate = [...this.players.values()].some(
      (existing) => existing.name.toLowerCase() === displayName.toLowerCase()
    );
    if (duplicate) {
      throw new SessionError(409, "name_taken", "Someone in this session already has that name.");
    }

    const token = createToken();
    const player = {
      id: createPlayerId(),
      name: displayName,
      tokenHash: hashToken(token),
      joinedAt: now,
      lastSeenAt: now,
      role: ROLE.Runner,
      state: PLAYER_STATE.Active,
      lat: null,
      lon: null,
      accuracy: null,
      positionAt: 0,
      rejectedUpdates: 0,
      boundaryStrikes: 0,
      connected: true,
      disconnectedAnnounced: false,
      capturesMade: 0,
      capturedAt: 0,
      capturedBy: null,
      convertedAt: 0,
      outAt: 0,
      outReason: "",
      revealedLat: null,
      revealedLon: null,
      revealedAt: 0,
      lastPositionBroadcastAt: 0,
      lastPublishedLat: null,
      lastPublishedLon: null,
      lastProximityAlertAt: 0,
      proximityAlerts: 0,
    };

    this.players.set(player.id, player);
    this.addEvent("join", `${displayName} joined.`, now);
    return { player, token };
  }

  /**
   * Starts the session and assigns roles.
   * Normally needs at least two players so there is always someone to hunt; `practice` relaxes
   * that to one player with no hunters, which is how a single phone can field-test GPS and the
   * map before an event.
   */
  start({ config, now, rng = defaultRng, practice = false }) {
    if (this.phase === PHASE.Running) {
      throw new SessionError(409, "already_running", "This session is already running.");
    }
    if (this.phase === PHASE.Ended) {
      throw new SessionError(409, "already_ended", "This session has finished.");
    }
    if (config && typeof config === "object") {
      // Keep the play area fixed once players have been told where it is, but allow the
      // organiser to tune timing at the last moment.
      const current = this.config;
      const merged = normaliseConfig({ ...current, ...config });
      merged.centreLat = current.centreLat;
      merged.centreLon = current.centreLon;
      merged.areaRadiusMetres = current.areaRadiusMetres;
      this.config = merged;
    }
    const minimumPlayers = practice ? 1 : 2;
    if (this.players.size < minimumPlayers) {
      throw new SessionError(
        409,
        "not_enough_players",
        practice
          ? "Nobody has joined this session yet."
          : "At least two players must join before the session can start."
      );
    }

    const players = [...this.players.values()];
    let hunterCount = this.config.startingHunterCount;
    if (hunterCount <= 0) {
      hunterCount = Math.max(1, Math.round(players.length * 0.1));
    }
    hunterCount = Math.min(hunterCount, players.length - 1);

    // Fisher-Yates so hunters are chosen fairly and reproducibly when a test supplies an rng.
    for (let i = players.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = players[i];
      players[i] = players[j];
      players[j] = tmp;
    }

    for (let i = 0; i < players.length; i++) {
      const player = players[i];
      player.role = i < hunterCount ? ROLE.Hunter : ROLE.Runner;
      player.state = PLAYER_STATE.Active;
    }

    this.phase = PHASE.Running;
    this.outcome = OUTCOME.Undecided;
    this.startedAt = now;
    this.endedAt = 0;
    this.revealsPublished = 0;
    this.nextRevealAt = now + this.config.revealIntervalSeconds * 1000;
    this.lastPositionBroadcastAt = 0;

    this.addEvent(
      "start",
      `Session started: ${hunterCount} hunter${hunterCount === 1 ? "" : "s"}, ${
        players.length - hunterCount
      } runner${players.length - hunterCount === 1 ? "" : "s"}.`,
      now
    );
    if (hunterCount === 0) {
      this.addEvent("practice", "Practice session: no hunters were assigned.", now);
    }
    this.addEvent(
      "rules",
      `Play area is a ${this.config.areaRadiusMetres} m radius circle. Leaving it eliminates you.`,
      now
    );
    this.reveal(now);
    return this.appliedConfig();
  }

  appliedConfig() {
    return {
      ...publicConfig(this.config),
      centreLat: this.config.centreLat,
      centreLon: this.config.centreLon,
    };
  }

  end({ now, outcome = OUTCOME.Aborted, reason = "Session ended by the organiser." }) {
    if (this.phase === PHASE.Ended) {
      return;
    }
    this.phase = PHASE.Ended;
    this.outcome = outcome;
    this.endedAt = now;
    this.addEvent("end", reason, now);
    this.releaseWaiters();
  }

  /**
   * Starts the next hunt immediately for the same players and settings. Every participant
   * may ask for a rematch once the previous hunt has ended; the session is already over, so
   * this cannot interrupt play. Transient hunt state is cleared before roles are reassigned.
   */
  rematch({ now, rng = defaultRng }) {
    if (this.phase !== PHASE.Ended) {
      throw new SessionError(409, "not_ended", "Only a finished session can be replayed.");
    }

    this.events = [];
    this.ranging = new Map();
    this.rangingDeliveries = new Map();
    this.ranges = new Map();

    for (const player of this.players.values()) {
      player.role = ROLE.Runner;
      player.state = PLAYER_STATE.Active;
      player.lat = null;
      player.lon = null;
      player.accuracy = null;
      player.positionAt = 0;
      player.rejectedUpdates = 0;
      player.boundaryStrikes = 0;
      player.capturesMade = 0;
      player.capturedAt = 0;
      player.capturedBy = null;
      player.convertedAt = 0;
      player.outAt = 0;
      player.outReason = "";
      player.revealedLat = null;
      player.revealedLon = null;
      player.revealedAt = 0;
      player.lastPositionBroadcastAt = 0;
      player.lastPublishedLat = null;
      player.lastPublishedLon = null;
      player.lastProximityAlertAt = 0;
      player.proximityAlerts = 0;
    }

    this.phase = PHASE.Lobby;
    this.outcome = OUTCOME.Undecided;
    this.startedAt = 0;
    this.endedAt = 0;

    const applied = this.start({
      now,
      config: this.config,
      practice: this.players.size < 2,
      rng,
    });
    this.releaseWaiters();
    return applied;
  }

  // ------------------------------------------------------------------ location

  /**
   * Records a position report. Returns `{accepted, reason}`.
   * Rejects reports that would require impossible travel; three consecutive rejections are
   * accepted so a genuine GPS re-fix cannot desync a player for the rest of the game.
   */
  updatePosition({ player, lat, lon, accuracy, now }) {
    player.lastSeenAt = now;
    if (player.disconnectedAnnounced) {
      player.disconnectedAnnounced = false;
      player.connected = true;
      this.addEvent("reconnect", `${player.name} reconnected.`, now);
    }

    if (!isValidLatitude(lat) || !isValidLongitude(lon)) {
      return { accepted: false, reason: "invalid_position" };
    }
    if (player.state === PLAYER_STATE.Out) {
      return { accepted: false, reason: "out_of_play" };
    }
    if (this.phase === PHASE.Ended) {
      return { accepted: false, reason: "session_ended" };
    }

    const reportedAccuracy = isFiniteNumber(accuracy) ? Math.min(1000, Math.max(0, accuracy)) : null;

    if (player.positionAt > 0 && player.lat !== null) {
      const seconds = (now - player.positionAt) / 1000;
      if (seconds > 0.25) {
        const travelled = distanceMetres(
          { lat: player.lat, lon: player.lon },
          { lat, lon }
        );
        // Allow the reported GPS accuracy and a small margin for genuine movement.
        const allowance = Math.max(
          this.config.maxSpeedMetresPerSecond * seconds,
          (reportedAccuracy ?? 10) * 2
        ) + 15;
        if (travelled > allowance && player.rejectedUpdates < 2) {
          player.rejectedUpdates += 1;
          return { accepted: false, reason: "implausible_speed" };
        }
      }
    }

    player.rejectedUpdates = 0;
    player.lat = lat;
    player.lon = lon;
    player.accuracy = reportedAccuracy;
    player.positionAt = now;

    this._checkBoundary(player, now);
    this._maybeBroadcastPosition(player, now);
    return { accepted: true, reason: "ok" };
  }

  _checkBoundary(player, now) {
    const distance = distanceMetres(
      { lat: this.config.centreLat, lon: this.config.centreLon },
      { lat: player.lat, lon: player.lon }
    );
    const tolerance = Math.max(15, player.accuracy ?? 0);
    if (distance > this.config.areaRadiusMetres + tolerance) {
      player.boundaryStrikes += 1;
      if (player.boundaryStrikes >= this.config.boundaryStrikeLimit) {
        this._eliminate(player, "left the play area", now);
      }
    } else {
      player.boundaryStrikes = 0;
    }
  }

  /** Hunters are public, so their movement has to reach other clients — but not too often. */
  _maybeBroadcastPosition(player, now) {
    if (player.role !== ROLE.Hunter || player.state === PLAYER_STATE.Out) {
      return;
    }
    if (now - this.lastPositionBroadcastAt < POSITION_BROADCAST_INTERVAL_MS) {
      return;
    }
    const moved =
      player.lastPublishedLat === null ||
      distanceMetres(
        { lat: player.lastPublishedLat, lon: player.lastPublishedLon },
        { lat: player.lat, lon: player.lon }
      ) >= POSITION_BROADCAST_METRES;
    if (!moved) {
      return;
    }
    player.lastPublishedLat = player.lat;
    player.lastPublishedLon = player.lon;
    player.lastPositionBroadcastAt = now;
    this.lastPositionBroadcastAt = now;
    this.bump(now);
  }

  // ------------------------------------------------------------------ game loop

  reveal(now) {
    let published = 0;
    for (const player of this.players.values()) {
      if (player.role === ROLE.Runner && player.state === PLAYER_STATE.Active && player.lat !== null) {
        player.revealedLat = player.lat;
        player.revealedLon = player.lon;
        player.revealedAt = this.elapsedSeconds(now);
        published += 1;
      }
    }
    this.revealsPublished += 1;
    this.addEvent(
      "reveal",
      `Reveal ${this.revealsPublished}: ${published} runner position${published === 1 ? "" : "s"} published.`,
      now
    );
  }

  /**
   * Advances timers, reveals, catches and disconnections.
   * Safe to call often; cheap when nothing is due.
   */
  tick(now) {
    if (this.phase === PHASE.Lobby) {
      return;
    }
    if (this.phase === PHASE.Ended) {
      return;
    }

    // Reveals can be overdue after a pause, so catch up without firing a burst of them.
    if (this.config.revealIntervalSeconds > 0 && now >= this.nextRevealAt) {
      this.reveal(now);
      const intervalMs = this.config.revealIntervalSeconds * 1000;
      this.nextRevealAt += intervalMs;
      if (this.nextRevealAt <= now) {
        this.nextRevealAt = now + intervalMs;
      }
    }

    this._resolveProximityCaptures(now);
    if (this.phase !== PHASE.Running) {
      return;
    }

    this._checkDisconnections(now);

    const elapsed = this.elapsedSeconds(now);
    if (elapsed >= this.config.durationSeconds) {
      this.end({
        now,
        outcome: OUTCOME.RunnersSurvived,
        reason: "Time is up. The remaining runners survived.",
      });
    }
  }

  _resolveProximityCaptures(now) {
    const hunters = [];
    const runners = [];
    for (const player of this.players.values()) {
      if (player.state !== PLAYER_STATE.Active || player.lat === null) {
        continue;
      }
      if (!this.positionIsFresh(player, now)) {
        continue;
      }
      if (player.role === ROLE.Hunter) {
        hunters.push(player);
      } else {
        runners.push(player);
      }
    }
    if (hunters.length === 0 || runners.length === 0) {
      return;
    }

    for (const runner of runners) {
      for (const hunter of hunters) {
        if (runner.state !== PLAYER_STATE.Active) {
          break;
        }
        // A measured gap beats two GPS fixes added together, but only when both
        // phones reported one recently enough to describe this moment.
        const measured = this._rangedMeasurement(runner, hunter, now);
        const distance = measured.decided
          ? measured.metres
          : distanceMetres(
              { lat: runner.lat, lon: runner.lon },
              { lat: hunter.lat, lon: hunter.lon }
            );
        const limit =
          this.config.captureRadiusMetres +
          (measured.decided ? RANGING.CaptureToleranceMetres : 0);
        if (distance <= limit) {
          this._capture(runner, hunter, "close contact", now);
        }
      }
    }
  }

  /** Hunter-initiated tag. The server checks proximity; the client is never trusted. */
  tag({ player, targetId, now }) {
    if (this.phase !== PHASE.Running) {
      return { ok: false, reason: "not_running" };
    }
    if (player.role !== ROLE.Hunter || player.state === PLAYER_STATE.Out) {
      return { ok: false, reason: "not_a_hunter" };
    }
    const target = this.players.get(targetId);
    if (!target) {
      return { ok: false, reason: "target_not_found" };
    }
    if (target.role !== ROLE.Runner || target.state !== PLAYER_STATE.Active) {
      return { ok: false, reason: "target_not_a_runner" };
    }
    if (!this.positionIsFresh(player, now)) {
      return { ok: false, reason: "your_position_is_stale" };
    }
    if (!this.positionIsFresh(target, now)) {
      return { ok: false, reason: "target_position_is_stale" };
    }
    const measured = this._rangedMeasurement(player, target, now);
    const distance = measured.decided
      ? measured.metres
      : distanceMetres(
          { lat: player.lat, lon: player.lon },
          { lat: target.lat, lon: target.lon }
        );
    const limit =
      this.config.captureRadiusMetres +
      (measured.decided ? RANGING.CaptureToleranceMetres : 0);
    if (distance > limit) {
      return { ok: false, reason: "too_far", distanceMetres: Math.round(distance) };
    }
    this._capture(target, player, "tag", now);
    return { ok: true, reason: "captured" };
  }

  /**
   * Offers this player's ranging token for a peer, so the two phones can measure
   * the distance between themselves directly. Called by both sides; when both
   * offers are present the tokens are swapped and each player collects the
   * other's on their next sync.
   *
   * The server is deliberately strict about who may be paired: same running
   * session, both still playing, both with a fresh position, and close enough on
   * that position for the radio to have any chance. That keeps the relay from
   * becoming a way to make any two phones in the city talk to each other.
   */
  requestRanging({ player, peerId, token, now }) {
    if (this.phase !== PHASE.Running) {
      return { ok: false, reason: "not_running" };
    }
    if (player.state !== PLAYER_STATE.Active) {
      return { ok: false, reason: "not_playing" };
    }
    if (typeof token !== "string" || token.length === 0 || token.length > RANGING.MaxTokenLength) {
      return { ok: false, reason: "invalid_token" };
    }
    if (typeof peerId !== "string" || peerId.length === 0 || peerId === player.id) {
      return { ok: false, reason: "invalid_peer" };
    }
    const peer = this.players.get(peerId);
    if (!peer) {
      return { ok: false, reason: "peer_not_found" };
    }
    if (peer.state !== PLAYER_STATE.Active) {
      return { ok: false, reason: "peer_not_playing" };
    }
    if (player.lat === null || peer.lat === null) {
      return { ok: false, reason: "position_unknown" };
    }
    if (!this.positionIsFresh(player, now) || !this.positionIsFresh(peer, now)) {
      return { ok: false, reason: "position_stale" };
    }

    const separation = distanceMetres(
      { lat: player.lat, lon: player.lon },
      { lat: peer.lat, lon: peer.lon }
    );
    if (separation > RANGING.MaxSeparationMetres) {
      return { ok: false, reason: "too_far", separationMetres: Math.round(separation) };
    }

    this._pruneRanging(now);
    this.ranging.set(player.id, { peerId: peer.id, token, at: now });

    const reciprocal = this.ranging.get(peer.id);
    if (reciprocal && reciprocal.peerId === player.id) {
      this._deliverRanging(peer.id, { peerId: player.id, token, at: now });
      this._deliverRanging(player.id, { peerId: peer.id, token: reciprocal.token, at: now });
      this.ranging.delete(peer.id);
      this.ranging.delete(player.id);
      this.bump(now);
      return { ok: true, paired: true };
    }

    // Wake the peer's long poll so it can answer the offer promptly.
    this.bump(now);
    return { ok: true, paired: false };
  }

  /**
   * Peer tokens waiting for this player, oldest first. Held until they expire
   * rather than handed over once, so a lost response does not cost the pairing:
   * a repeated token is harmless to a client that already holds it.
   */
  rangingDeliveriesFor(player, now) {
    this._pruneRanging(now);
    const deliveries = this.rangingDeliveries.get(player.id);
    if (!deliveries || deliveries.length === 0) {
      return [];
    }
    return deliveries.map((entry) => ({
      peerId: entry.peerId,
      token: entry.token,
      ageSeconds: Math.max(0, Math.round((now - entry.at) / 1000)),
    }));
  }

  /** Players waiting on this one to answer a ranging offer. */
  pendingRangingRequests(player, now) {
    this._pruneRanging(now);
    const requests = [];
    for (const [requesterId, offer] of this.ranging) {
      if (offer.peerId !== player.id) {
        continue;
      }
      requests.push({
        peerId: requesterId,
        ageSeconds: Math.max(0, Math.round((now - offer.at) / 1000)),
      });
    }
    return requests;
  }

  /**
   * Records the distance this phone measured to a peer, as reported by its
   * ultra-wideband session. A capture later needs one of these from each phone;
   * a single report is kept but changes nothing on its own.
   */
  reportRange({ player, peerId, distanceMetres, now }) {
    if (this.phase !== PHASE.Running) {
      return { ok: false, reason: "not_running" };
    }
    if (player.state !== PLAYER_STATE.Active) {
      return { ok: false, reason: "not_playing" };
    }
    if (typeof peerId !== "string" || peerId.length === 0 || peerId === player.id) {
      return { ok: false, reason: "invalid_peer" };
    }
    const peer = this.players.get(peerId);
    if (!peer) {
      return { ok: false, reason: "peer_not_found" };
    }
    if (peer.state !== PLAYER_STATE.Active) {
      return { ok: false, reason: "peer_not_playing" };
    }
    if (
      typeof distanceMetres !== "number" ||
      !Number.isFinite(distanceMetres) ||
      distanceMetres < 0 ||
      distanceMetres > RANGING.MaxRangeMetres
    ) {
      return { ok: false, reason: "invalid_distance" };
    }

    const key = player.id < peer.id ? `${player.id}|${peer.id}` : `${peer.id}|${player.id}`;
    const entry = this.ranges.get(key) ?? {};
    entry[player.id] = { distanceMetres, at: now };
    this.ranges.set(key, entry);
    return { ok: true };
  }

  /**
   * The measured gap between two players, when both phones have reported one
   * recently and the two reports agree. The larger of the two is used, so a
   * capture needs both phones to say they are close. Anything else — one report,
   * a stale report, a wild disagreement — is not decided, and the caller falls
   * back to GPS.
   */
  _rangedMeasurement(a, b, now) {
    const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
    const entry = this.ranges.get(key);
    if (!entry) {
      return { decided: false };
    }
    const fromA = entry[a.id];
    const fromB = entry[b.id];
    if (!fromA || !fromB) {
      return { decided: false };
    }
    if (
      now - fromA.at > RANGING.MeasurementFreshMs ||
      now - fromB.at > RANGING.MeasurementFreshMs
    ) {
      return { decided: false };
    }
    if (Math.abs(fromA.distanceMetres - fromB.distanceMetres) > RANGING.MaxDisagreementMetres) {
      return { decided: false };
    }
    return { decided: true, metres: Math.max(fromA.distanceMetres, fromB.distanceMetres) };
  }

  _deliverRanging(playerId, entry) {
    const list = this.rangingDeliveries.get(playerId) ?? [];
    list.push(entry);
    while (list.length > RANGING.MaxDeliveries) {
      list.shift();
    }
    this.rangingDeliveries.set(playerId, list);
  }

  _pruneRanging(now) {
    for (const [playerId, offer] of this.ranging) {
      if (now - offer.at > RANGING.OfferLifetimeMs) {
        this.ranging.delete(playerId);
      }
    }
    for (const [playerId, list] of this.rangingDeliveries) {
      const kept = list.filter((entry) => now - entry.at <= RANGING.OfferLifetimeMs);
      if (kept.length === 0) {
        this.rangingDeliveries.delete(playerId);
      } else {
        this.rangingDeliveries.set(playerId, kept);
      }
    }
    for (const [key, entry] of this.ranges) {
      const live = Object.values(entry).some(
        (report) => now - report.at <= RANGING.MeasurementFreshMs
      );
      if (!live) {
        this.ranges.delete(key);
      }
    }
  }

  _capture(runner, hunter, method, now) {
    if (this.phase !== PHASE.Running) {
      return;
    }
    runner.role = ROLE.Hunter;
    runner.state = PLAYER_STATE.Converted;
    runner.capturedAt = now;
    runner.capturedBy = hunter ? hunter.id : null;
    runner.convertedAt = now;
    if (hunter) {
      hunter.capturesMade += 1;
    }
    this.addEvent(
      "capture",
      hunter
        ? `${hunter.name} caught ${runner.name} (${method}). ${runner.name} is now a hunter.`
        : `${runner.name} was caught (${method}) and is now a hunter.`,
      now
    );
    this._checkWinCondition(now);
  }

  _eliminate(player, reason, now) {
    if (player.state === PLAYER_STATE.Out) {
      return;
    }
    player.state = PLAYER_STATE.Out;
    player.outAt = now;
    player.outReason = reason;
    this.addEvent("eliminated", `${player.name} was eliminated: ${reason}.`, now);
    this._checkWinCondition(now);
  }

  _checkWinCondition(now) {
    if (this.phase !== PHASE.Running) {
      return;
    }
    const runnersLeft = [...this.players.values()].filter(
      (player) => player.role === ROLE.Runner && player.state === PLAYER_STATE.Active
    ).length;
    if (runnersLeft === 0) {
      this.end({
        now,
        outcome: OUTCOME.AllRunnersCaptured,
        reason: "Every runner has been caught. Hunters win.",
      });
    }
  }

  _checkDisconnections(now) {
    const limit = this.config.disconnectAfterSeconds * 1000;
    for (const player of this.players.values()) {
      if (player.connected && now - player.lastSeenAt > limit) {
        player.connected = false;
        player.disconnectedAnnounced = true;
        this.addEvent("disconnect", `${player.name} lost connection.`, now);
      }
    }
  }

  // ------------------------------------------------------------------ views

  /**
   * @param {object} options
   * @param {string} options.playerId viewer
   * @param {number} [options.sinceSeq] only return events newer than this
   * @param {number} options.now
   */
  snapshotFor({ playerId, sinceSeq = 0, now }) {
    const viewer = this.players.get(playerId);
    if (!viewer) {
      throw new SessionError(401, "unknown_player", "Unknown player.");
    }

    const elapsed = this.elapsedSeconds(now);
    const remaining = this.startedAt
      ? Math.max(0, this.config.durationSeconds - elapsed)
      : this.config.durationSeconds;
    const secondsUntilNextReveal =
      this.phase === PHASE.Running && this.nextRevealAt
        ? Math.max(0, (this.nextRevealAt - now) / 1000)
        : 0;

    const players = [];
    const hunted =
      this.phase === PHASE.Running &&
      viewer.role === ROLE.Runner &&
      viewer.state === PLAYER_STATE.Active &&
      viewer.lat !== null;
    let nearestHunter = null;
    let nearestHunterMetres = 0;
    for (const player of this.players.values()) {
      players.push(this._playerView(player, viewer, now));
      if (!hunted) continue;
      if (
        player.role !== ROLE.Hunter ||
        player.state === PLAYER_STATE.Out ||
        player.lat === null ||
        !this.positionIsFresh(player, now)
      ) {
        continue;
      }
      const metres = distanceMetres(
        { lat: viewer.lat, lon: viewer.lon },
        { lat: player.lat, lon: player.lon }
      );
      if (nearestHunter === null || metres < nearestHunterMetres) {
        nearestHunter = player;
        nearestHunterMetres = metres;
      }
    }
    const alert = this._proximityAlert(viewer, nearestHunter, nearestHunterMetres, now);

    const events = this.events
      .filter((event) => event.seq > sinceSeq)
      .slice(-EVENTS_PER_SNAPSHOT)
      .map((event) => ({
        seq: event.seq,
        type: event.type,
        message: event.message,
        at: roundSeconds((event.at - (this.startedAt || this.createdAt)) / 1000),
      }));

    return {
      seq: this.seq,
      serverTime: new Date(now).toISOString(),
      code: this.code,
      phase: this.phase,
      outcome: this.outcome,
      elapsedSeconds: roundSeconds(elapsed),
      remainingSeconds: roundSeconds(remaining),
      secondsUntilNextReveal: roundSeconds(secondsUntilNextReveal),
      revealsPublished: this.revealsPublished,
      area: {
        centerLat: roundCoord(this.config.centreLat),
        centerLon: roundCoord(this.config.centreLon),
        radiusMetres: this.config.areaRadiusMetres,
      },
      config: publicConfig(this.config),
      you: {
        id: viewer.id,
        name: viewer.name,
        role: viewer.role,
        state: viewer.state,
        connected: viewer.connected,
        capturesMade: viewer.capturesMade,
      },
      players,
      events,
      alert,
      awards: this._awards(),
    };
  }

  /**
   * Builds the warning the hunted see. `hunterNear` stays true for as long as a hunter is inside
   * the warning radius so a HUD can hold a warning up. `issuedCount` rises only when a new
   * warning is due, which is the value a client watches so that one warning fires one
   * notification rather than one per sync.
   */
  _proximityAlert(viewer, hunter, metres, now) {
    const alert = {
      hunterNear: false,
      distanceMetres: 0,
      hunterName: "",
      issuedCount: viewer.proximityAlerts ?? 0,
      issuedAtSeconds: 0,
    };
    if (!hunter || metres > PROXIMITY.AlertMetres) {
      return alert;
    }
    alert.hunterNear = true;
    alert.distanceMetres = Math.round(metres);
    alert.hunterName = hunter.name;
    const last = viewer.lastProximityAlertAt ?? 0;
    if (now - last >= PROXIMITY.CooldownMs) {
      viewer.lastProximityAlertAt = now;
      viewer.proximityAlerts = alert.issuedCount + 1;
      alert.issuedCount = viewer.proximityAlerts;
      alert.issuedAtSeconds = Math.round(this.elapsedSeconds(now));
      // The transport turns these into push notifications once the sync has been answered.
      this.alertQueue.push({
        playerId: viewer.id,
        playerName: viewer.name,
        hunterName: hunter.name,
        distanceMetres: alert.distanceMetres,
        at: now,
      });
      if (this.alertQueue.length > 500) {
        this.alertQueue.splice(0, this.alertQueue.length - 500);
      }
    }
    return alert;
  }

  /** Warnings raised since the last call. Delivery never blocks a hunt. */
  drainAlerts() {
    if (this.alertQueue.length === 0) {
      return [];
    }
    const alerts = this.alertQueue;
    this.alertQueue = [];
    return alerts;
  }

  /**
   * Remembers where to push warnings for one player. A browser hands out a fresh endpoint per
   * subscription, so a device that subscribes twice simply replaces its old one.
   */
  setPushSubscription(player, subscription, now) {
    player.pushSubscription = subscription;
    player.pushSubscribedAt = now;
    return subscription;
  }

  forgetPushSubscription(playerId) {
    const player = this.players.get(playerId);
    if (!player || !player.pushSubscription) {
      return false;
    }
    player.pushSubscription = null;
    player.pushSubscribedAt = 0;
    return true;
  }

  pushSubscriptionFor(playerId) {
    const player = this.players.get(playerId);
    return player?.pushSubscription ?? null;
  }

  /**
   * End-of-hunt trophies, computed from the server's own records so every client shows the
   * same winners. Names are empty until the session has ended.
   */
  _awards() {
    const empty = { bestZombie: "", bestZombieCaptures: 0, lastSurvivor: "", survivors: "" };
    if (this.phase !== PHASE.Ended) {
      return empty;
    }

    const players = [...this.players.values()];
    let best = null;
    for (const player of players) {
      if (player.capturesMade <= 0) continue;
      if (
        best === null ||
        player.capturesMade > best.capturesMade ||
        (player.capturesMade === best.capturesMade &&
          (player.name.localeCompare(best.name) < 0 ||
            (player.name === best.name && player.id < best.id)))
      ) {
        best = player;
      }
    }

    // A converted runner is now a hunter, but capturedAt still records that they started
    // the hunt as a runner. That makes it possible to name the final runner to fall.
    let lastOut = null;
    let lastOutAt = -1;
    for (const player of players) {
      const startedAsRunner =
        player.state === PLAYER_STATE.Converted || player.role === ROLE.Runner;
      if (!startedAsRunner) continue;
      const leftAt = Math.max(player.capturedAt, player.outAt);
      if (leftAt <= 0) continue;
      if (leftAt > lastOutAt || (leftAt === lastOutAt && lastOut && player.name.localeCompare(lastOut.name) < 0)) {
        lastOut = player;
        lastOutAt = leftAt;
      }
    }

    const survivors = players
      .filter((player) => player.role === ROLE.Runner && player.state === PLAYER_STATE.Active)
      .map((player) => player.name)
      .sort((a, b) => a.localeCompare(b));

    return {
      bestZombie: best ? best.name : "",
      bestZombieCaptures: best ? best.capturesMade : 0,
      lastSurvivor:
        this.outcome === OUTCOME.AllRunnersCaptured && lastOut ? lastOut.name : "",
      survivors: this.outcome === OUTCOME.RunnersSurvived ? survivors.join(", ") : "",
    };
  }

  _playerView(player, viewer, now) {
    const isYou = player.id === viewer.id;

    // Unity's JsonUtility cannot read null into numeric fields and treats null objects as
    // default instances, so no field below is ever null: callers must check hasPosition
    // before trusting the coordinates, and positionIsLive before treating them as current.
    const view = {
      id: player.id,
      name: player.name,
      role: player.role,
      state: player.state,
      you: isYou,
      connected: player.connected,
      hasPosition: false,
      position: { lat: 0, lon: 0 },
      positionIsLive: false,
      positionAgeSeconds: 0,
      positionPublishedAt: 0,
      accuracyMetres: 0,
    };

    if (player.state === PLAYER_STATE.Out || player.lat === null) {
      return view;
    }

    const fresh = this.positionIsFresh(player, now);
    const accuracy = player.accuracy === null ? 0 : Math.round(player.accuracy);

    // Your own position is always live; hunters are public; runners only on a reveal.
    if (isYou || player.role === ROLE.Hunter) {
      return {
        ...view,
        hasPosition: true,
        position: { lat: roundCoord(player.lat), lon: roundCoord(player.lon) },
        positionIsLive: fresh,
        positionAgeSeconds: roundSeconds((now - player.positionAt) / 1000),
        positionPublishedAt: roundSeconds(this.elapsedSeconds(player.positionAt > 0 ? player.positionAt : now)),
        accuracyMetres: accuracy,
      };
    }

    if (player.revealedLat === null) {
      return view;
    }

    return {
      ...view,
      hasPosition: true,
      position: { lat: roundCoord(player.revealedLat), lon: roundCoord(player.revealedLon) },
      positionIsLive: false,
      positionAgeSeconds: roundSeconds(Math.max(0, this.elapsedSeconds(now) - player.revealedAt)),
      positionPublishedAt: roundSeconds(player.revealedAt),
    };
  }

  /** Called by the sync endpoint: refreshes liveness without recording a position. */
  heartbeat(player, now) {
    player.lastSeenAt = now;
  }

  // ------------------------------------------------------------------ serialisation

  toJSON() {
    return {
      code: this.code,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      phase: this.phase,
      outcome: this.outcome,
      config: this.config,
      organiserTokenHash: this.organiserTokenHash,
      seq: this.seq,
      events: this.events.slice(-MAX_STORED_EVENTS),
      revealsPublished: this.revealsPublished,
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      nextRevealAt: this.nextRevealAt,
      lastPositionBroadcastAt: this.lastPositionBroadcastAt,
      players: [...this.players.values()],
      // Ranging is real gameplay state: two phones may pair on one instance and
      // deliver the tokens from another. Maps have no JSON representation, so
      // they are stored as entry arrays and rebuilt in fromJSON.
      ranging: [...this.ranging.entries()],
      rangingDeliveries: [...this.rangingDeliveries.entries()],
      ranges: [...this.ranges.entries()],
    };
  }

  static fromJSON(data) {
    const session = new Session({
      code: data.code,
      now: data.createdAt,
      config: data.config,
      organiserToken: "",
    });
    session.organiserTokenHash = data.organiserTokenHash ?? "";
    session.updatedAt = data.updatedAt ?? data.createdAt;
    session.phase = data.phase ?? PHASE.Lobby;
    session.outcome = data.outcome ?? OUTCOME.Undecided;
    session.seq = data.seq ?? 0;
    session.events = Array.isArray(data.events) ? data.events : [];
    session.revealsPublished = data.revealsPublished ?? 0;
    session.startedAt = data.startedAt ?? 0;
    session.endedAt = data.endedAt ?? 0;
    session.nextRevealAt = data.nextRevealAt ?? 0;
    session.lastPositionBroadcastAt = data.lastPositionBroadcastAt ?? 0;
    session.players = new Map();
    for (const player of data.players ?? []) {
      session.players.set(player.id, {
        rejectedUpdates: 0,
        boundaryStrikes: 0,
        connected: true,
        disconnectedAnnounced: false,
        capturesMade: 0,
        revealedLat: null,
        revealedLon: null,
        revealedAt: 0,
        lastPositionBroadcastAt: 0,
        lastPublishedLat: null,
        lastPublishedLon: null,
        lastProximityAlertAt: 0,
        proximityAlerts: 0,
        ...player,
      });
    }
    session.ranging = new Map(Array.isArray(data.ranging) ? data.ranging : []);
    session.rangingDeliveries = new Map(
      Array.isArray(data.rangingDeliveries) ? data.rangingDeliveries : []
    );
    session.ranges = new Map(Array.isArray(data.ranges) ? data.ranges : []);
    return session;
  }
}
