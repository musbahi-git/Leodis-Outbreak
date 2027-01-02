import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_PLAYERS,
  OUTCOME,
  PHASE,
  PLAYER_STATE,
  PROXIMITY,
  RANGING,
  ROLE,
  Session,
  SessionError,
} from "../src/session.js";

const CENTRE = { lat: 53.81083, lon: -1.56111 };
const T0 = Date.UTC(2027, 0, 1, 12, 0, 0);

/** Metres north of the play-area centre, as a coordinate. */
function north(metres) {
  return { lat: CENTRE.lat + metres / 111320, lon: CENTRE.lon };
}

function makeSession(overrides = {}) {
  return new Session({
    code: "ABC123",
    now: T0,
    organiserToken: "organiser-token",
    config: {
      durationSeconds: 600,
      revealIntervalSeconds: 60,
      captureRadiusMetres: 12,
      areaRadiusMetres: 280,
      centreLat: CENTRE.lat,
      centreLon: CENTRE.lon,
      startingHunterCount: 1,
      stalePositionSeconds: 20,
      disconnectAfterSeconds: 45,
      ...overrides,
    },
  });
}

function joinTwo(session, now = T0) {
  const a = session.join({ name: "Ahmad", now });
  const b = session.join({ name: "Sara", now });
  return { a, b };
}

function roleOf(session, id) {
  return session.playerById(id).role;
}

test("join rejects empty and duplicate names", () => {
  const session = makeSession();
  assert.throws(() => session.join({ name: "", now: T0 }), SessionError);
  assert.throws(() => session.join({ name: "   ", now: T0 }), SessionError);
  session.join({ name: "Ahmad", now: T0 });
  assert.throws(() => session.join({ name: "ahmad", now: T0 }), /already has that name/);
});

test("join trims and caps names", () => {
  const session = makeSession();
  const { player } = session.join({ name: "  Ahmad   Khan  ", now: T0 });
  assert.equal(player.name, "Ahmad Khan");
  const { player: longName } = session.join({ name: "x".repeat(80), now: T0 });
  assert.equal(longName.name.length, 24);
});

test("start needs two players and assigns one hunter", () => {
  const session = makeSession();
  session.join({ name: "Ahmad", now: T0 });
  assert.throws(() => session.start({ now: T0 }), /At least two players/);

  const { b } = joinTwo2(session);
  session.start({ now: T0, rng: () => 0.5 });
  assert.equal(session.phase, PHASE.Running);
  const hunters = [...session.players.values()].filter((p) => p.role === ROLE.Hunter);
  const runners = [...session.players.values()].filter((p) => p.role === ROLE.Runner);
  assert.equal(hunters.length, 1);
  assert.equal(runners.length, 2);
  void b;
});

function joinTwo2(session) {
  // The first test already added Ahmad; add two more so role maths stays explicit.
  const b = session.join({ name: "Sara", now: T0 });
  const c = session.join({ name: "Tom", now: T0 });
  return { b, c };
}

test("practice mode starts with one player and no hunters", () => {
  const session = makeSession();
  session.join({ name: "Ahmad", now: T0 });
  assert.throws(() => session.start({ now: T0 }), /At least two players/);

  session.start({ now: T0, practice: true });
  assert.equal(session.phase, PHASE.Running);
  const hunters = [...session.players.values()].filter((p) => p.role === ROLE.Hunter);
  const runners = [...session.players.values()].filter((p) => p.role === ROLE.Runner);
  assert.equal(hunters.length, 0);
  assert.equal(runners.length, 1);
  assert.ok(session.events.some((event) => event.type === "practice"));
});

test("starting hunter count is clamped to leave at least one runner", () => {
  const session = makeSession({ startingHunterCount: 50 });
  session.join({ name: "Ahmad", now: T0 });
  session.join({ name: "Sara", now: T0 });
  session.start({ now: T0, rng: () => 0.3 });
  const hunters = [...session.players.values()].filter((p) => p.role === ROLE.Hunter);
  const runners = [...session.players.values()].filter((p) => p.role === ROLE.Runner);
  assert.equal(hunters.length, 1);
  assert.equal(runners.length, 1);
});

test("the first reveal happens at start", () => {
  const session = makeSession();
  joinTwo(session);
  session.start({ now: T0, rng: () => 0 });
  assert.equal(session.revealsPublished, 1);
  assert.ok(session.events.some((event) => event.type === "reveal"));
});

test("runners are only visible at their revealed position", () => {
  const session = makeSession({ revealIntervalSeconds: 15 });
  const { a, b } = joinTwo(session);
  session.start({ now: T0, rng: () => 0 });

  const hunter = [...session.players.values()].find((p) => p.role === ROLE.Hunter);
  const runner = [a.player, b.player].find((p) => p.role === ROLE.Runner);
  const otherRunner = [a.player, b.player].find((p) => p !== runner);

  // Runner reports a position but no reveal has included it yet.
  session.updatePosition({ player: runner, ...north(60), accuracy: 5, now: T0 + 1000 });
  let snapshot = session.snapshotFor({ playerId: hunter.id, now: T0 + 2000 });
  let view = snapshot.players.find((p) => p.id === runner.id);
  assert.equal(view.hasPosition, false, "hunter must not see an un-revealed runner");

  // Next reveal publishes it.
  session.tick(T0 + 15000);
  snapshot = session.snapshotFor({ playerId: hunter.id, now: T0 + 16000 });
  view = snapshot.players.find((p) => p.id === runner.id);
  assert.ok(view.hasPosition, "hunter sees the revealed position");
  const revealed = { ...view.position };

  // Runner moves again; the hunter must still see the old revealed point.
  session.updatePosition({ player: runner, ...north(80), accuracy: 5, now: T0 + 17000 });
  snapshot = session.snapshotFor({ playerId: hunter.id, now: T0 + 18000 });
  view = snapshot.players.find((p) => p.id === runner.id);
  assert.deepEqual(view.position, revealed);
  assert.equal(view.positionIsLive, false);

  // The runner always sees their own live position.
  snapshot = session.snapshotFor({ playerId: runner.id, now: T0 + 18000 });
  const own = snapshot.players.find((p) => p.id === runner.id);
  assert.equal(own.positionIsLive, true);
  assert.ok(Math.abs(own.position.lat - north(80).lat) < 1e-6);

  // Another runner also only sees the revealed point.
  snapshot = session.snapshotFor({ playerId: otherRunner.id, now: T0 + 18000 });
  const fromOther = snapshot.players.find((p) => p.id === runner.id);
  assert.deepEqual(fromOther.position, revealed);
});

test("hunters are visible live", () => {
  const session = makeSession();
  const { a } = joinTwo(session);
  session.start({ now: T0, rng: () => 0 });
  const hunter = [...session.players.values()].find((p) => p.role === ROLE.Hunter);

  session.updatePosition({ player: hunter, ...north(40), accuracy: 5, now: T0 + 1000 });
  const snapshot = session.snapshotFor({ playerId: a.player.id, now: T0 + 2000 });
  const view = snapshot.players.find((p) => p.id === hunter.id);
  assert.ok(view.hasPosition);
  assert.equal(view.positionIsLive, true);
});

test("close contact captures a runner and converts them to a hunter", () => {
  const session = makeSession();
  const { a, b } = joinTwo(session);
  session.start({ now: T0, rng: () => 0 });
  const hunter = [...session.players.values()].find((p) => p.role === ROLE.Hunter);
  const runner = [a.player, b.player].find((p) => p.role === ROLE.Runner);

  session.updatePosition({ player: hunter, ...north(100), accuracy: 4, now: T0 + 1000 });
  session.updatePosition({ player: runner, ...north(105), accuracy: 4, now: T0 + 1100 });
  session.tick(T0 + 2000);

  const updated = session.playerById(runner.id);
  assert.equal(updated.role, ROLE.Hunter);
  assert.equal(updated.state, PLAYER_STATE.Converted);
  assert.ok(session.events.some((event) => event.type === "capture"));

  const snapshot = session.snapshotFor({ playerId: a.player.id, now: T0 + 3000 });
  const view = snapshot.players.find((p) => p.id === runner.id);
  assert.equal(view.role, ROLE.Hunter);
  assert.equal(view.state, PLAYER_STATE.Converted);
});

test("a distant hunter does not capture", () => {
  const session = makeSession();
  const { a, b } = joinTwo(session);
  session.start({ now: T0, rng: () => 0 });
  const hunter = [...session.players.values()].find((p) => p.role === ROLE.Hunter);
  const runner = [a.player, b.player].find((p) => p.role === ROLE.Runner);

  session.updatePosition({ player: hunter, ...north(0), accuracy: 4, now: T0 + 1000 });
  session.updatePosition({ player: runner, ...north(100), accuracy: 4, now: T0 + 1100 });
  session.tick(T0 + 2000);
  assert.equal(session.playerById(runner.id).role, ROLE.Runner);
});

test("stale positions are not used for captures", () => {
  const session = makeSession({ stalePositionSeconds: 5 });
  const { a, b } = joinTwo(session);
  session.start({ now: T0, rng: () => 0 });
  const hunter = [...session.players.values()].find((p) => p.role === ROLE.Hunter);
  const runner = [a.player, b.player].find((p) => p.role === ROLE.Runner);

  session.updatePosition({ player: hunter, ...north(100), accuracy: 4, now: T0 + 1000 });
  session.updatePosition({ player: runner, ...north(104), accuracy: 4, now: T0 + 1200 });
  // Nine seconds later both reports are stale; the capture must not fire.
  session.tick(T0 + 12000);
  assert.equal(session.playerById(runner.id).role, ROLE.Runner);
});

test("tag captures within range and refuses beyond it", () => {
  const session = makeSession();
  const { a, b } = joinTwo(session);
  session.start({ now: T0, rng: () => 0 });
  const hunter = [...session.players.values()].find((p) => p.role === ROLE.Hunter);
  const runner = [a.player, b.player].find((p) => p.role === ROLE.Runner);

  session.updatePosition({ player: hunter, ...north(200), accuracy: 4, now: T0 + 1000 });
  session.updatePosition({ player: runner, ...north(160), accuracy: 4, now: T0 + 1000 });
  const far = session.tag({ player: hunter, targetId: runner.id, now: T0 + 1500 });
  assert.equal(far.ok, false);
  assert.equal(far.reason, "too_far");

  // Walk 44 m over five seconds: a plausible pace for the anti-spoofing check.
  session.updatePosition({ player: runner, ...north(204), accuracy: 4, now: T0 + 6000 });
  const near = session.tag({ player: hunter, targetId: runner.id, now: T0 + 6500 });
  assert.equal(near.ok, true);
  assert.equal(session.playerById(runner.id).role, ROLE.Hunter);
});

test("a runner cannot tag", () => {
  const session = makeSession();
  const { a, b } = joinTwo(session);
  session.start({ now: T0, rng: () => 0 });
  const hunter = [...session.players.values()].find((p) => p.role === ROLE.Hunter);
  const runner = [a.player, b.player].find((p) => p.role === ROLE.Runner);
  const result = session.tag({ player: runner, targetId: hunter.id, now: T0 + 1000 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "not_a_hunter");
});

test("leaving the play area eliminates a player", () => {
  const session = makeSession({ areaRadiusMetres: 100, boundaryStrikeLimit: 1 });
  const { a } = joinTwo(session);
  session.start({ now: T0, rng: () => 0 });

  session.updatePosition({ player: a.player, ...north(160), accuracy: 5, now: T0 + 1000 });
  assert.equal(session.playerById(a.player.id).state, PLAYER_STATE.Out);
  assert.ok(session.events.some((event) => event.type === "eliminated"));
});

test("brief excursions outside the circle need repeated reports", () => {
  const session = makeSession({ areaRadiusMetres: 100, boundaryStrikeLimit: 3 });
  const { a } = joinTwo(session);
  session.start({ now: T0, rng: () => 0 });
  const player = session.playerById(a.player.id);

  // Each 40 m step takes ten seconds, so the anti-spoofing check accepts them.
  session.updatePosition({ player, ...north(160), accuracy: 5, now: T0 + 10000 });
  assert.equal(player.state, PLAYER_STATE.Active, "one report outside is only a strike");
  session.updatePosition({ player, ...north(80), accuracy: 5, now: T0 + 20000 });
  assert.equal(player.boundaryStrikes, 0, "coming back inside clears the strikes");

  session.updatePosition({ player, ...north(160), accuracy: 5, now: T0 + 30000 });
  session.updatePosition({ player, ...north(200), accuracy: 5, now: T0 + 40000 });
  assert.equal(player.state, PLAYER_STATE.Active, "two strikes in a row is still playable");
  session.updatePosition({ player, ...north(240), accuracy: 5, now: T0 + 50000 });
  assert.equal(player.state, PLAYER_STATE.Out, "the third strike eliminates");
});

test("impossible jumps are ignored, then accepted to recover", () => {
  const session = makeSession();
  const { a } = joinTwo(session);
  session.start({ now: T0, rng: () => 0 });
  const player = session.playerById(a.player.id);

  const first = session.updatePosition({ player, ...north(0), accuracy: 5, now: T0 + 1000 });
  assert.equal(first.accepted, true);

  // 5 km in two seconds is not travel.
  const jump = session.updatePosition({ player, ...north(5000), accuracy: 5, now: T0 + 3000 });
  assert.equal(jump.accepted, false);
  assert.equal(jump.reason, "implausible_speed");

  // Two more rejections in a row are tolerated so a real re-fix cannot lock a player out.
  session.updatePosition({ player, ...north(5000), accuracy: 5, now: T0 + 4000 });
  const recovered = session.updatePosition({ player, ...north(5000), accuracy: 5, now: T0 + 5000 });
  assert.equal(recovered.accepted, true);
});

test("disconnections are announced once", () => {
  const session = makeSession({ disconnectAfterSeconds: 30 });
  const { a } = joinTwo(session);
  session.start({ now: T0, rng: () => 0 });

  const lostConnection = () =>
    session.events.filter(
      (event) => event.type === "disconnect" && event.message === `${a.player.name} lost connection.`
    );

  session.tick(T0 + 31000);
  assert.equal(session.playerById(a.player.id).connected, false);
  assert.equal(lostConnection().length, 1);

  session.tick(T0 + 40000);
  assert.equal(lostConnection().length, 1, "a disconnect is announced once");

  session.updatePosition({ player: session.playerById(a.player.id), ...north(10), accuracy: 5, now: T0 + 41000 });
  assert.equal(session.playerById(a.player.id).connected, true);
  assert.ok(session.events.some((event) => event.type === "reconnect"));
});

test("time up ends the session with runners surviving", () => {
  const session = makeSession({ durationSeconds: 60 });
  joinTwo(session);
  session.start({ now: T0, rng: () => 0 });
  session.tick(T0 + 61000);
  assert.equal(session.phase, PHASE.Ended);
  assert.equal(session.outcome, OUTCOME.RunnersSurvived);
});

test("capturing every runner ends the session", () => {
  const session = makeSession({ durationSeconds: 600 });
  const { a, b } = joinTwo(session);
  session.start({ now: T0, rng: () => 0 });
  const hunter = [...session.players.values()].find((p) => p.role === ROLE.Hunter);
  const runners = [a.player, b.player].filter((p) => p.role === ROLE.Runner);

  session.updatePosition({ player: hunter, ...north(100), accuracy: 4, now: T0 + 1000 });
  for (const [index, runner] of runners.entries()) {
    session.updatePosition({ player: runner, ...north(101 + index), accuracy: 4, now: T0 + 1100 });
  }
  session.tick(T0 + 2000);
  assert.equal(session.phase, PHASE.Ended);
  assert.equal(session.outcome, OUTCOME.AllRunnersCaptured);
});

test("the results name the best zombie and the last runner caught", () => {
  const session = makeSession({ areaRadiusMetres: 500 });
  const a = session.join({ name: "Ahmad", now: T0 });
  const b = session.join({ name: "Sara", now: T0 });
  const c = session.join({ name: "Tom", now: T0 });
  session.start({ now: T0, rng: () => 0 });

  const hunter = [...session.players.values()].find((p) => p.role === ROLE.Hunter);
  const runners = [a.player, b.player, c.player].filter((p) => p.role === ROLE.Runner);
  assert.equal(runners.length, 2);
  const [first, second] = runners;

  session.updatePosition({ player: hunter, ...north(100), accuracy: 4, now: T0 + 1000 });
  session.updatePosition({ player: first, ...north(101), accuracy: 4, now: T0 + 1000 });
  session.updatePosition({ player: second, ...north(130), accuracy: 4, now: T0 + 1000 });
  session.tick(T0 + 2000);
  assert.equal(session.playerById(first.id).state, PLAYER_STATE.Converted);

  session.updatePosition({ player: second, ...north(104), accuracy: 4, now: T0 + 3000 });
  session.tick(T0 + 4000);
  assert.equal(session.phase, PHASE.Ended);
  assert.equal(session.outcome, OUTCOME.AllRunnersCaptured);

  const snapshot = session.snapshotFor({ playerId: hunter.id, now: T0 + 4000 });
  assert.equal(snapshot.awards.bestZombie, hunter.name);
  assert.equal(snapshot.awards.bestZombieCaptures, 2);
  assert.equal(snapshot.awards.lastSurvivor, second.name);
  assert.equal(snapshot.awards.survivors, "");
});

test("a time-out names the runners still free and has no last survivor", () => {
  const session = makeSession({ durationSeconds: 60 });
  const { a } = joinTwo(session);
  session.start({ now: T0, rng: () => 0 });
  session.tick(T0 + 61000);

  const runner = [...session.players.values()].find((p) => p.role === ROLE.Runner);
  const snapshot = session.snapshotFor({ playerId: a.player.id, now: T0 + 61000 });
  assert.equal(snapshot.awards.survivors, runner.name);
  assert.equal(snapshot.awards.lastSurvivor, "");
  assert.equal(snapshot.awards.bestZombie, "");
  assert.equal(snapshot.awards.bestZombieCaptures, 0);
});

test("the organiser can end and announce", () => {
  const session = makeSession();
  joinTwo(session);
  session.start({ now: T0, rng: () => 0 });
  session.addEvent("announce", "Spotted a hunter near the pavilion.", T0 + 5000);
  assert.ok(session.events.some((event) => event.type === "announce"));
  session.end({ now: T0 + 6000 });
  assert.equal(session.phase, PHASE.Ended);
  assert.equal(session.outcome, OUTCOME.Aborted);
});

test("events are only sent once past the client's sequence number", () => {
  const session = makeSession();
  const { a } = joinTwo(session);
  const first = session.snapshotFor({ playerId: a.player.id, now: T0 });
  assert.ok(first.events.length >= 2);
  assert.equal(first.events[0].seq > 0, true);

  const second = session.snapshotFor({ playerId: a.player.id, sinceSeq: first.seq, now: T0 });
  assert.equal(second.events.length, 0);
});

test("organiser and player tokens are verified by hash", () => {
  const session = makeSession();
  assert.equal(session.authenticateOrganiser("organiser-token"), true);
  assert.equal(session.authenticateOrganiser("wrong"), false);
  const { token } = session.join({ name: "Ahmad", now: T0 });
  assert.ok(session.authenticatePlayer(token));
  assert.equal(session.authenticatePlayer("nope"), null);
});

test("snapshots survive a JSON round trip", () => {
  const session = makeSession();
  const { a, b } = joinTwo(session);
  session.start({ now: T0, rng: () => 0 });
  const hunter = [...session.players.values()].find((p) => p.role === ROLE.Hunter);
  session.updatePosition({ player: hunter, ...north(50), accuracy: 4, now: T0 + 1000 });

  const restored = Session.fromJSON(JSON.parse(JSON.stringify(session.toJSON())));
  assert.equal(restored.code, session.code);
  assert.equal(restored.phase, session.phase);
  assert.equal(restored.playerCount, session.playerCount);
  assert.equal(restored.authenticateOrganiser("organiser-token"), true);

  const original = session.snapshotFor({ playerId: a.player.id, now: T0 + 2000 });
  const copy = restored.snapshotFor({ playerId: a.player.id, now: T0 + 2000 });
  assert.equal(copy.players.length, original.players.length);
  assert.equal(copy.phase, original.phase);
  assert.equal(copy.revealsPublished, original.revealsPublished);
  void b;
});

test("roleOf helper sees the assigned role", () => {
  const session = makeSession();
  const { a } = joinTwo(session);
  session.start({ now: T0, rng: () => 0 });
  assert.ok([ROLE.Runner, ROLE.Hunter].includes(roleOf(session, a.player.id)));
});

/** Three players, one hunter, positions set so distances are easy to reason about. */
function huntWithPositions(hunterMetres, runnerMetres, atMs = 0) {
  const session = makeSession();
  joinTwo(session);
  session.join({ name: "Tom", now: T0 });
  session.start({ now: T0, rng: () => 0.5 });
  const players = [...session.players.values()];
  const hunter = players.find((p) => p.role === ROLE.Hunter);
  const runner = players.find((p) => p.role === ROLE.Runner);
  session.updatePosition({ player: hunter, ...north(hunterMetres), accuracy: 5, now: T0 + atMs });
  session.updatePosition({ player: runner, ...north(runnerMetres), accuracy: 5, now: T0 + atMs });
  return { session, hunter, runner };
}

test("a nearby hunter raises one warning per cooldown for the hunted", () => {
  const { session, hunter, runner } = huntWithPositions(0, 40);

  const first = session.snapshotFor({ playerId: runner.id, now: T0 + 1000 });
  assert.equal(first.alert.hunterNear, true);
  assert.ok(
    Math.abs(first.alert.distanceMetres - 40) <= 2,
    `expected about 40 m, got ${first.alert.distanceMetres}`
  );
  assert.equal(first.alert.hunterName, hunter.name);
  assert.equal(first.alert.issuedCount, 1);

  const again = session.snapshotFor({ playerId: runner.id, now: T0 + 2000 });
  assert.equal(again.alert.hunterNear, true);
  assert.equal(again.alert.issuedCount, 1, "the cooldown holds the second warning back");

  // A hunter who stopped reporting goes stale, so refresh the fix before the next warning.
  const laterAt = T0 + 1000 + PROXIMITY.CooldownMs;
  session.updatePosition({ player: hunter, ...north(0), accuracy: 5, now: laterAt });
  const later = session.snapshotFor({ playerId: runner.id, now: laterAt });
  assert.equal(later.alert.hunterNear, true);
  assert.equal(later.alert.issuedCount, 2);
  assert.ok(later.alert.issuedAtSeconds >= 31);
});

test("hunters are never warned and a distant hunter is not nearby", () => {
  const { session, hunter, runner } = huntWithPositions(0, 200);

  const hunterView = session.snapshotFor({ playerId: hunter.id, now: T0 + 1000 });
  assert.equal(hunterView.alert.hunterNear, false);
  assert.equal(hunterView.alert.issuedCount, 0);

  const runnerView = session.snapshotFor({ playerId: runner.id, now: T0 + 1000 });
  assert.equal(runnerView.alert.hunterNear, false);
  assert.equal(runnerView.alert.distanceMetres, 0);
  assert.equal(runnerView.alert.issuedCount, 0);
});

test("a stale hunter fix cannot raise a warning", () => {
  const { session, runner } = huntWithPositions(0, 40);
  const staleAt = T0 + (session.config.stalePositionSeconds + 5) * 1000;
  const view = session.snapshotFor({ playerId: runner.id, now: staleAt });
  assert.equal(view.alert.hunterNear, false);
  assert.equal(view.alert.issuedCount, 0);
});

test("a caught runner stops being warned", () => {
  const { session, hunter, runner } = huntWithPositions(0, 5);
  session.updatePosition({ player: hunter, ...north(0), accuracy: 2, now: T0 + 1000 });
  const tagged = session.tag({ player: hunter, targetId: runner.id, now: T0 + 1000 });
  assert.equal(tagged.ok, true);
  const view = session.snapshotFor({ playerId: runner.id, now: T0 + 1500 });
  assert.equal(view.alert.hunterNear, false);
});

test("lobby and ended sessions reject game actions", async () => {
  const session = makeSession();
  assert.equal(session.isRunning, false);
  assert.equal(session.isEnded, false);
  const first = session.join({ name: "Ahmad", now: T0 });
  assert.equal(session.positionIsFresh(first.player, T0), false);
  await session.waitForChange(0, 0);
  const pending = session.waitForChange(0, 1000);
  session.releaseWaiters();
  await pending;
  await session.waitForChange(0, 5);

  session.tick(T0);
  assert.equal(session.tag({ player: first.player, targetId: "none", now: T0 }).reason, "not_running");
  assert.equal(
    session.requestRanging({ player: first.player, peerId: "none", token: "t", now: T0 }).reason,
    "not_running"
  );
  const range = session.reportRange({
    player: first.player,
    peerId: "none",
    distanceMetres: 1,
    now: T0,
  });
  assert.equal(range.reason, "not_running");
  session._capture(first.player, null, "test", T0);
  session._eliminate(first.player, "test", T0);
  session._eliminate(first.player, "test", T0);

  const second = session.join({ name: "Sara", now: T0 });
  session.start({ now: T0, rng: () => 0 });
  assert.equal(session.isRunning, true);
  assert.throws(() => session.start({ now: T0 }), /already running/);
  assert.throws(() => session.join({ name: "Tom", now: T0 }), /already started/);
  session.end({ now: T0 + 1000 });
  assert.equal(session.isEnded, true);
  session.end({ now: T0 + 2000 });
  session.tick(T0 + 2000);
  assert.throws(() => session.start({ now: T0 + 2000 }), /has finished/);
  assert.throws(
    () => session.snapshotFor({ playerId: "not-a-player", now: T0 + 2000 }),
    (error) => error.statusCode === 401 && error.code === "unknown_player"
  );

  assert.equal(session.forgetPushSubscription("not-a-player"), false);
  assert.equal(session.forgetPushSubscription(first.player.id), false);
  session.setPushSubscription(first.player, { endpoint: "https://push.example.test/x" }, T0);
  assert.equal(session.forgetPushSubscription(first.player.id), true);

  const ended = session.updatePosition({ player: second.player, ...north(1), accuracy: 5, now: T0 + 2000 });
  assert.equal(ended.reason, "session_ended");
});

test("a session refuses more players than its cap and trims old events", () => {
  const session = makeSession();
  for (let i = 0; i < MAX_PLAYERS; i++) {
    session.join({ name: `P${i}`, now: T0 });
  }
  assert.throws(
    () => session.join({ name: "One more", now: T0 }),
    (error) => error.statusCode === 409 && error.code === "session_full"
  );
  assert.equal(session.events.length, 200);
});

test("position updates reject invalid, eliminated and interrupted reports", () => {
  const session = makeSession();
  joinTwo(session);
  session.start({ now: T0, rng: () => 0.5 });
  const hunter = [...session.players.values()].find((player) => player.role === ROLE.Hunter);
  const runner = [...session.players.values()].find((player) => player.role === ROLE.Runner);

  assert.equal(
    session.updatePosition({ player: hunter, lat: 999, lon: CENTRE.lon, accuracy: 5, now: T0 + 1000 })
      .reason,
    "invalid_position"
  );
  assert.equal(
    session.updatePosition({ player: runner, ...north(1), accuracy: 5, now: T0 + 1000 }).accepted,
    true
  );

  session.updatePosition({ player: hunter, ...north(10), accuracy: 5, now: T0 + 1000 });
  const broadcast = session.updatePosition({
    player: hunter,
    ...north(12),
    accuracy: 5,
    now: T0 + 1500,
  });
  assert.equal(broadcast.accepted, true, "a position inside the broadcast interval is still stored");

  hunter.state = PLAYER_STATE.Out;
  assert.equal(
    session.updatePosition({ player: hunter, ...north(10), accuracy: 5, now: T0 + 2000 }).reason,
    "out_of_play"
  );
  hunter.state = PLAYER_STATE.Active;
  session.end({ now: T0 + 3000 });
  assert.equal(
    session.updatePosition({ player: hunter, ...north(10), accuracy: 5, now: T0 + 3000 }).reason,
    "session_ended"
  );
});

test("tag rejects missing, converted and stale targets", () => {
  const session = makeSession();
  joinTwo(session);
  session.join({ name: "Tom", now: T0 });
  session.start({ now: T0, rng: () => 0.5 });
  const players = [...session.players.values()];
  const hunter = players.find((player) => player.role === ROLE.Hunter);
  const target = players.find((player) => player.role === ROLE.Runner);

  assert.equal(session.tag({ player: target, targetId: hunter.id, now: T0 }).reason, "not_a_hunter");
  assert.equal(session.tag({ player: hunter, targetId: "missing", now: T0 }).reason, "target_not_found");

  target.role = ROLE.Hunter;
  assert.equal(
    session.tag({ player: hunter, targetId: target.id, now: T0 }).reason,
    "target_not_a_runner"
  );
  target.role = ROLE.Runner;

  assert.equal(
    session.tag({ player: hunter, targetId: target.id, now: T0 }).reason,
    "your_position_is_stale"
  );
  session.updatePosition({ player: hunter, ...north(0), accuracy: 5, now: T0 + 1000 });
  assert.equal(
    session.tag({ player: hunter, targetId: target.id, now: T0 + 1000 }).reason,
    "target_position_is_stale"
  );
});

test("ranging and range reports reject players who are not in play", () => {
  const session = makeSession();
  const first = session.join({ name: "Ahmad", now: T0 });
  const second = session.join({ name: "Sara", now: T0 });
  session.start({ now: T0, rng: () => 0.5 });

  first.player.state = PLAYER_STATE.Out;
  assert.equal(
    session.requestRanging({ player: first.player, peerId: second.player.id, token: "t", now: T0 })
      .reason,
    "not_playing"
  );
  assert.equal(
    session.reportRange({
      player: first.player,
      peerId: second.player.id,
      distanceMetres: 1,
      now: T0,
    }).reason,
    "not_playing"
  );
  first.player.state = PLAYER_STATE.Active;

  assert.equal(
    session.reportRange({
      player: first.player,
      peerId: first.player.id,
      distanceMetres: 1,
      now: T0,
    }).reason,
    "invalid_peer"
  );
  assert.equal(
    session.reportRange({
      player: first.player,
      peerId: "missing",
      distanceMetres: 1,
      now: T0,
    }).reason,
    "peer_not_found"
  );

  second.player.state = PLAYER_STATE.Out;
  assert.equal(
    session.requestRanging({ player: first.player, peerId: second.player.id, token: "t", now: T0 })
      .reason,
    "peer_not_playing"
  );
  assert.equal(
    session.reportRange({
      player: first.player,
      peerId: second.player.id,
      distanceMetres: 1,
      now: T0,
    }).reason,
    "peer_not_playing"
  );
  second.player.state = PLAYER_STATE.Active;

  for (let i = 0; i < RANGING.MaxDeliveries + 1; i++) {
    session._deliverRanging(first.player.id, { peerId: "peer", token: `t${i}`, at: T0 });
  }
  assert.equal(session.rangingDeliveries.get(first.player.id).length, RANGING.MaxDeliveries);

  session.ranging.set("stale", { peerId: "peer", token: "t", at: T0 });
  session.rangingDeliveries.set("stale", [{ peerId: "peer", token: "t", at: T0 }]);
  session.ranges.set("stale", { a: { distanceMetres: 1, at: T0 } });
  session._pruneRanging(T0 + 10 * 60 * 1000);
  assert.equal(session.ranging.has("stale"), false);
  assert.equal(session.rangingDeliveries.has("stale"), false);
  assert.equal(session.ranges.has("stale"), false);
});

test("awards break capture ties by name, then by id", () => {
  const session = makeSession();
  session.join({ name: "Zoe", now: T0 });
  session.join({ name: "Amy", now: T0 });
  session.join({ name: "Bob", now: T0 });
  session.start({ now: T0, rng: () => 0.5 });
  const players = [...session.players.values()];
  for (const player of players) {
    player.capturesMade = 1;
  }
  players[2].name = "Amy";
  session.end({ now: T0 + 1000 });
  const awards = session._awards();
  assert.equal(awards.bestZombie, "Amy");
  assert.equal(awards.bestZombieCaptures, 1);
});

test("the alert queue is capped at the transport limit", () => {
  const { session, hunter, runner } = huntWithPositions(0, 40);
  for (let i = 0; i < 500; i++) {
    session.alertQueue.push({ filler: i });
  }
  session._proximityAlert(runner, hunter, 40, T0 + 1000);
  assert.equal(session.alertQueue.length, 500);
  assert.equal(session.alertQueue.at(-1).playerId, runner.id);
});

test("releaseWaiters wakes every waiting poll and clears the queue", async () => {
  const session = makeSession();
  session.join({ name: "Ahmad", now: T0 });
  const sinceSeq = session.seq;
  const first = session.waitForChange(sinceSeq, 60_000);
  const second = session.waitForChange(sinceSeq, 60_000);
  assert.equal(session._waiters.size, 2);

  session.releaseWaiters();
  await Promise.all([first, second]);
  assert.equal(session._waiters.size, 0);
});

test("a second hunter skips a runner already captured in the same tick", () => {
  const session = makeSession({ startingHunterCount: 2 });
  session.join({ name: "Ahmad", now: T0 });
  session.join({ name: "Sara", now: T0 });
  session.join({ name: "Tom", now: T0 });
  session.start({ now: T0, rng: () => 0 });

  const hunters = [...session.players.values()].filter((p) => p.role === ROLE.Hunter);
  const runner = [...session.players.values()].find((p) => p.role === ROLE.Runner);
  assert.equal(hunters.length, 2);

  let offset = 100;
  for (const hunter of hunters) {
    session.updatePosition({ player: hunter, ...north(offset), accuracy: 4, now: T0 + 1000 });
    offset += 2;
  }
  session.updatePosition({ player: runner, ...north(101), accuracy: 4, now: T0 + 1100 });
  session.tick(T0 + 2000);

  assert.equal(session.playerById(runner.id).role, ROLE.Hunter);
  assert.equal(
    session.events.filter((event) => event.type === "capture").length,
    1,
    "a runner is captured only once per tick"
  );
});