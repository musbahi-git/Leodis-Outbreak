import assert from "node:assert/strict";
import test from "node:test";
import { RANGING, Session } from "../src/session.js";

const CENTRE = { lat: 53.81083, lon: -1.56111 };
const T0 = Date.UTC(2027, 0, 1, 12, 0, 0);

/** Metres north of the play-area centre, as a coordinate. */
function north(metres) {
  return { lat: CENTRE.lat + metres / 111320, lon: CENTRE.lon };
}

function makeSession() {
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
    },
  });
}

/** Two players, hunt running, nobody placed yet. */
function running() {
  const session = makeSession();
  const a = session.join({ name: "Ahmad", now: T0 }).player;
  const b = session.join({ name: "Sara", now: T0 }).player;
  session.start({ now: T0, rng: () => 0 });
  return { session, a, b };
}

/** Give a player a real reported position, `metres` north of centre. */
function place(session, player, metres, at) {
  const result = session.updatePosition({ player, ...north(metres), accuracy: 5, now: at });
  assert.equal(result.accepted, true, result.reason);
}

test("ranging is refused before the hunt starts", () => {
  const session = makeSession();
  const a = session.join({ name: "Ahmad", now: T0 }).player;
  const b = session.join({ name: "Sara", now: T0 }).player;
  const result = session.requestRanging({ player: a, peerId: b.id, token: "tok-a", now: T0 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "not_running");
});

test("ranging needs a position from both phones", () => {
  const { session, a, b } = running();
  place(session, a, 0, T0 + 1000);
  const result = session.requestRanging({ player: a, peerId: b.id, token: "tok-a", now: T0 + 2000 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "position_unknown");
});

test("ranging refuses positions too old to trust", () => {
  const { session, a, b } = running();
  place(session, a, 0, T0 + 1000);
  place(session, b, 30, T0 + 1000);
  const result = session.requestRanging({
    player: a,
    peerId: b.id,
    token: "tok-a",
    now: T0 + 1000 + 25000,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "position_stale");
});

test("a pair too far apart for the radio is refused", () => {
  const { session, a, b } = running();
  place(session, a, 0, T0 + 1000);
  place(session, b, RANGING.MaxSeparationMetres + 40, T0 + 1000);
  const result = session.requestRanging({ player: a, peerId: b.id, token: "tok-a", now: T0 + 2000 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "too_far");
  assert.ok(result.separationMetres >= RANGING.MaxSeparationMetres + 35);
});

test("tokens must be plausible and the peer must be someone else", () => {
  const { session, a, b } = running();
  place(session, a, 0, T0 + 1000);
  place(session, b, 30, T0 + 1000);
  const at = T0 + 2000;
  assert.equal(session.requestRanging({ player: a, peerId: a.id, token: "t", now: at }).reason, "invalid_peer");
  assert.equal(session.requestRanging({ player: a, peerId: "", token: "t", now: at }).reason, "invalid_peer");
  assert.equal(session.requestRanging({ player: a, peerId: b.id, token: "", now: at }).reason, "invalid_token");
  assert.equal(
    session.requestRanging({
      player: a,
      peerId: b.id,
      token: "x".repeat(RANGING.MaxTokenLength + 1),
      now: at,
    }).reason,
    "invalid_token"
  );
  assert.equal(session.requestRanging({ player: a, peerId: "nobody", token: "t", now: at }).reason, "peer_not_found");
});

test("one offer alone pairs nobody", () => {
  const { session, a, b } = running();
  place(session, a, 0, T0 + 1000);
  place(session, b, 30, T0 + 1000);
  const result = session.requestRanging({ player: a, peerId: b.id, token: "token-from-a", now: T0 + 2000 });
  assert.deepEqual(result, { ok: true, paired: false });
  assert.deepEqual(session.rangingDeliveriesFor(a, T0 + 2000), []);
  assert.deepEqual(session.rangingDeliveriesFor(b, T0 + 2000), []);
  assert.deepEqual(
    session.pendingRangingRequests(b, T0 + 2000).map((request) => request.peerId),
    [a.id]
  );
  assert.deepEqual(session.pendingRangingRequests(a, T0 + 2000), []);
});

test("matching offers swap tokens and each phone gets the other's", () => {
  const { session, a, b } = running();
  place(session, a, 0, T0 + 1000);
  place(session, b, 30, T0 + 1000);
  session.requestRanging({ player: a, peerId: b.id, token: "token-from-a", now: T0 + 2000 });
  const second = session.requestRanging({ player: b, peerId: a.id, token: "token-from-b", now: T0 + 2500 });
  assert.deepEqual(second, { ok: true, paired: true });

  const toA = session.rangingDeliveriesFor(a, T0 + 2600);
  assert.equal(toA.length, 1);
  assert.equal(toA[0].peerId, b.id);
  assert.equal(toA[0].token, "token-from-b");

  const toB = session.rangingDeliveriesFor(b, T0 + 2600);
  assert.equal(toB.length, 1);
  assert.equal(toB[0].peerId, a.id);
  assert.equal(toB[0].token, "token-from-a");

  // The pairing is complete, so neither side is still waiting on the other.
  assert.deepEqual(session.pendingRangingRequests(a, T0 + 2600), []);
  assert.deepEqual(session.pendingRangingRequests(b, T0 + 2600), []);
});

test("a relayed token survives a lost response and then expires", () => {
  const { session, a, b } = running();
  place(session, a, 0, T0 + 1000);
  place(session, b, 30, T0 + 1000);
  session.requestRanging({ player: a, peerId: b.id, token: "token-from-a", now: T0 + 2000 });
  session.requestRanging({ player: b, peerId: a.id, token: "token-from-b", now: T0 + 2500 });

  // Asking twice returns the same token, so a dropped response costs nothing.
  assert.equal(session.rangingDeliveriesFor(a, T0 + 3000)[0].token, "token-from-b");
  assert.equal(session.rangingDeliveriesFor(a, T0 + 4000)[0].token, "token-from-b");

  const expired = T0 + 2000 + RANGING.OfferLifetimeMs + 1000;
  assert.deepEqual(session.rangingDeliveriesFor(a, expired), []);
});

test("an unanswered offer expires instead of pairing later", () => {
  const { session, a, b } = running();
  place(session, a, 0, T0 + 1000);
  place(session, b, 30, T0 + 1000);
  session.requestRanging({ player: a, peerId: b.id, token: "token-from-a", now: T0 + 2000 });

  const later = T0 + 2000 + RANGING.OfferLifetimeMs + 1000;
  place(session, a, 0, later);
  place(session, b, 30, later);
  const result = session.requestRanging({ player: b, peerId: a.id, token: "token-from-b", now: later });
  assert.deepEqual(result, { ok: true, paired: false });
  assert.deepEqual(session.rangingDeliveriesFor(b, later), []);
  assert.deepEqual(
    session.pendingRangingRequests(a, later).map((request) => request.peerId),
    [b.id]
  );
});
