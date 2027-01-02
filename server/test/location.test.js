// Tests for the browser location controller. These drive the same state machine the phone runs,
// with a fake Geolocation API and a fake clock, so every branch is deterministic and no test
// needs a real GPS signal.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LOCATION_STATUS,
  LocationTracker,
  describeLocationFix,
  locationErrorMessage,
} from "../public/location.js";

function createClock(start = 1_000_000) {
  let now = start;
  let nextId = 1;
  const timers = new Map();

  return {
    now: () => now,
    setTimer(fn, delay) {
      const id = nextId++;
      timers.set(id, { fn, at: now + delay });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    tick(ms) {
      now += ms;
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= now)
        .sort((a, b) => a[1].at - b[1].at);
      for (const [id, timer] of due) {
        timers.delete(id);
        timer.fn();
      }
    },
    pending() {
      return timers.size;
    },
  };
}

function createGeolocation() {
  const geolocation = {
    getCalls: [],
    watchCalls: [],
    cleared: [],
    getCurrentPosition(success, error, options) {
      geolocation.getCalls.push({ success, error, options });
    },
    watchPosition(success, error, options) {
      const id = geolocation.watchCalls.length + 1;
      geolocation.watchCalls.push({ id, success, error, options });
      return id;
    },
    clearWatch(id) {
      geolocation.cleared.push(id);
    },
  };
  return geolocation;
}

function position(lat = 53.80657, lon = -1.55579, accuracy = 7.4) {
  return { coords: { latitude: lat, longitude: lon, accuracy } };
}

function createTracker(overrides = {}) {
  const clock = createClock();
  const geolocation = createGeolocation();
  const changes = [];
  const statuses = [];
  const tracker = new LocationTracker({
    geolocation,
    secureContext: true,
    now: clock.now,
    setTimer: (fn, delay) => clock.setTimer(fn, delay),
    clearTimer: (id) => clock.clearTimer(id),
    onChange: (fix) => changes.push(fix),
    onStatus: (status) => statuses.push(status),
    ...overrides,
  });
  return { tracker, clock, geolocation, changes, statuses };
}

test("timer callbacks keep the browser's global receiver", () => {
  const seen = [];
  function strictSetTimer(_callback, _delay) {
    seen.push(this);
  }
  function strictClearTimer(_id) {
    seen.push(this);
  }

  const tracker = new LocationTracker({
    geolocation: createGeolocation(),
    secureContext: true,
    setTimer: strictSetTimer,
    clearTimer: strictClearTimer,
  });

  const pending = tracker.start();
  tracker.stop();
  assert.equal(typeof pending.then, "function");
  assert.deepEqual(seen, [undefined, undefined], "timers must not receive the tracker as their receiver");
});

test("a first real fix is requested before the watch starts", async () => {
  const { tracker, geolocation, changes } = createTracker();

  const pending = tracker.start();
  assert.equal(geolocation.getCalls.length, 1, "the tap must request a fix immediately");
  assert.equal(geolocation.watchCalls.length, 0, "the watch waits for permission and a fix");
  assert.equal(geolocation.getCalls[0].options.enableHighAccuracy, true);
  assert.equal(geolocation.getCalls[0].options.maximumAge, 0);

  geolocation.getCalls[0].success(position());
  const result = await pending;

  assert.equal(result.ok, true);
  assert.deepEqual(result.fix, { lat: 53.80657, lon: -1.55579, accuracy: 7 });
  assert.equal(tracker.status, LOCATION_STATUS.Watching);
  assert.equal(geolocation.watchCalls.length, 1);
  assert.equal(changes.length, 1);
  assert.deepEqual(tracker.current(), { lat: 53.80657, lon: -1.55579, accuracy: 7 });
});

test("permission denial is explicit and does not start a watch", async () => {
  const { tracker, geolocation } = createTracker();

  const pending = tracker.start();
  geolocation.getCalls[0].error({ code: 1 });
  const result = await pending;

  assert.equal(result.ok, false);
  assert.equal(result.code, LOCATION_STATUS.Denied);
  assert.match(result.message, /iPhone/);
  assert.match(result.message, /Location Services/);
  assert.equal(tracker.status, LOCATION_STATUS.Denied);
  assert.equal(tracker.current(), null);
  assert.equal(geolocation.watchCalls.length, 0);
});

test("a timeout keeps searching and can still resolve on a later real fix", async () => {
  const { tracker, geolocation } = createTracker();

  const pending = tracker.start();
  geolocation.getCalls[0].error({ code: 3 });
  assert.equal(tracker.status, LOCATION_STATUS.Searching);
  assert.equal(geolocation.watchCalls.length, 1);

  geolocation.watchCalls[0].success(position(53.8066, -1.5558, 9));
  const result = await pending;

  assert.equal(result.ok, true);
  assert.equal(result.fix.accuracy, 9);
  assert.equal(tracker.status, LOCATION_STATUS.Watching);
});

test("the hard timeout rejects a page that never receives any callback", async () => {
  const { tracker, clock } = createTracker({ firstFixTimeoutMs: 500 });

  const pending = tracker.start();
  clock.tick(501);
  const result = await pending;

  assert.equal(result.ok, false);
  assert.equal(result.code, LOCATION_STATUS.Timeout);
  assert.equal(tracker.status, LOCATION_STATUS.Timeout);
  assert.match(result.message, /too long/);
});

test("a quiet watch is rebuilt and a fresh watch restores updates", async () => {
  const { tracker, clock, geolocation } = createTracker({ watchdogMs: 30000 });

  const pending = tracker.start();
  geolocation.getCalls[0].success(position());
  await pending;

  assert.equal(geolocation.watchCalls.length, 1);
  clock.tick(30_001);

  assert.deepEqual(geolocation.cleared, [1], "the silent watch must be cleared");
  assert.equal(geolocation.watchCalls.length, 2, "a replacement watch must be installed");
  assert.equal(geolocation.getCalls.length, 2, "a one-shot refresh must also run");
  assert.equal(tracker.status, LOCATION_STATUS.Searching);
  assert.equal(tracker.current(), null, "an old fix is not sent as the current position");

  geolocation.watchCalls[1].success(position(53.8068, -1.556, 6));
  assert.equal(tracker.status, LOCATION_STATUS.Watching);
  assert.deepEqual(tracker.current(), { lat: 53.8068, lon: -1.556, accuracy: 6 });
});

test("returning to the page refreshes a stale watch", async () => {
  const { tracker, clock, geolocation } = createTracker();

  const pending = tracker.start();
  geolocation.getCalls[0].success(position());
  await pending;

  clock.tick(9_000);
  tracker.resume();

  assert.equal(geolocation.cleared.length, 1);
  assert.equal(geolocation.watchCalls.length, 2);
  assert.equal(geolocation.getCalls.length, 2);
  assert.equal(tracker.status, LOCATION_STATUS.Searching);
  assert.match(tracker.message, /returning to the app/);
});

test("stopping clears the watch, all timers and the last fix", async () => {
  const { tracker, clock, geolocation } = createTracker();

  const pending = tracker.start();
  geolocation.getCalls[0].success(position());
  await pending;
  assert.ok(clock.pending() > 0);

  tracker.stop();

  assert.deepEqual(geolocation.cleared, [1]);
  assert.equal(clock.pending(), 0);
  assert.equal(tracker.current(), null);
  assert.equal(tracker.status, LOCATION_STATUS.Stopped);
});

test("an insecure page fails before asking for a position", async () => {
  const { tracker, geolocation } = createTracker({ secureContext: false });

  const result = await tracker.start();

  assert.equal(result.ok, false);
  assert.equal(result.code, LOCATION_STATUS.Insecure);
  assert.match(result.message, /HTTPS/);
  assert.equal(geolocation.getCalls.length, 0);
});

test("location copy is useful for the failure cases a phone actually hits", () => {
  assert.match(locationErrorMessage(1), /blocked/);
  assert.match(locationErrorMessage(2), /Precise Location/);
  assert.match(locationErrorMessage(3), /outdoors/);
  assert.match(locationErrorMessage(0, { secureContext: false }), /https/);
  assert.match(locationErrorMessage(99), /not available/);

  assert.equal(describeLocationFix({ lat: 53.80657, lon: -1.55579, accuracy: 7.4 }), "53.80657, -1.55579 · ±7 m");
  assert.equal(describeLocationFix({ lat: 53.80657, lon: -1.55579 }), "53.80657, -1.55579");
  assert.equal(describeLocationFix(null), "");
});

test("a snapshot exposes the latest fix and start reuses it", async () => {
  const { tracker, geolocation } = createTracker();
  const pending = tracker.start();
  geolocation.getCalls[0].success(position());
  await pending;

  assert.deepEqual(tracker.snapshot(), {
    status: LOCATION_STATUS.Watching,
    message: "",
    fix: { lat: 53.80657, lon: -1.55579, accuracy: 7 },
    lastFixAt: 1_000_000,
  });

  const repeated = await tracker.start();
  assert.equal(repeated.ok, true);
  assert.deepEqual(repeated.fix, { lat: 53.80657, lon: -1.55579, accuracy: 7 });
  assert.equal(geolocation.getCalls.length, 1, "a live fix avoids asking again");

  tracker.stop();
  assert.deepEqual(tracker.snapshot(), {
    status: LOCATION_STATUS.Stopped,
    message: "",
    fix: null,
    lastFixAt: null,
  });
});

test("a browser without geolocation fails cleanly", async () => {
  const { tracker } = createTracker({ geolocation: null });
  const result = await tracker.start();
  assert.equal(result.ok, false);
  assert.equal(result.code, LOCATION_STATUS.Unsupported);
  assert.match(result.message, /browser/);
});

test("a synchronous location failure is reported instead of throwing", async () => {
  const { tracker, geolocation } = createTracker();
  tracker.geolocation.getCurrentPosition = () => {
    throw new Error("blocked");
  };

  const result = await tracker.start();
  assert.equal(result.ok, false);
  assert.equal(result.code, LOCATION_STATUS.Unavailable);
  assert.match(result.message, /could not start location/);
  assert.equal(geolocation.watchCalls.length, 0);
});

test("an invalid fix keeps searching until a real one arrives", async () => {
  const { tracker, geolocation } = createTracker();
  const pending = tracker.start();

  geolocation.getCalls[0].success({ coords: { latitude: 200, longitude: 0 } });
  assert.equal(tracker.status, LOCATION_STATUS.Searching);
  assert.match(tracker.message, /invalid/);
  assert.equal(geolocation.watchCalls.length, 1);

  geolocation.watchCalls[0].success(position());
  const result = await pending;
  assert.equal(result.ok, true);
});

test("refresh requests handle success, errors and synchronous failures", async () => {
  const { tracker, geolocation } = createTracker();
  const pending = tracker.start();
  geolocation.getCalls[0].success(position());
  await pending;

  tracker._requestRefresh();
  geolocation.getCalls.at(-1).success(position(53.8067, -1.5559, 4));
  assert.equal(tracker.refreshInFlight, false);
  assert.deepEqual(tracker.current(), { lat: 53.8067, lon: -1.5559, accuracy: 4 });

  tracker._requestRefresh();
  geolocation.getCalls.at(-1).error({ code: 3 });
  assert.equal(tracker.refreshInFlight, false);
  assert.equal(tracker.status, LOCATION_STATUS.Searching);
  assert.match(tracker.message, /still waking up/);

  const original = tracker.geolocation.getCurrentPosition;
  tracker.geolocation.getCurrentPosition = () => {
    throw new Error("busy");
  };
  tracker._requestRefresh();
  assert.equal(tracker.refreshInFlight, false);

  tracker.geolocation.getCurrentPosition = original;
  tracker._requestRefresh();
  geolocation.getCalls.at(-1).error({ code: 1 });
  assert.equal(tracker.status, LOCATION_STATUS.Denied);
  assert.equal(tracker.active, false);
});

test("watch errors clear the watch and a restart timer rebuilds it", async () => {
  const { tracker, clock, geolocation } = createTracker();
  const pending = tracker.start();
  geolocation.getCalls[0].success(position());
  await pending;

  geolocation.watchCalls[0].error({ code: 2 });
  assert.equal(tracker.status, LOCATION_STATUS.Searching);
  assert.deepEqual(geolocation.cleared, [1]);
  clock.tick(3_000);

  assert.equal(geolocation.watchCalls.length, 2, "the restart timer installs a fresh watch");
  geolocation.watchCalls[1].error({ code: 1 });
  assert.equal(tracker.status, LOCATION_STATUS.Denied);
  assert.equal(tracker.active, false);
});

test("a watch error while the first fix is pending asks for a refresh", async () => {
  const { tracker, geolocation } = createTracker();
  const pending = tracker.start();

  geolocation.getCalls[0].error({ code: 2 });
  assert.equal(geolocation.watchCalls.length, 1);
  geolocation.watchCalls[0].error({ code: 2 });
  assert.equal(geolocation.getCalls.length, 2, "the pending start requests another fix");

  geolocation.getCalls[1].success(position());
  const result = await pending;
  assert.equal(result.ok, true);
});

test("watch construction and cleanup failures do not break the tracker", async () => {
  const { tracker, geolocation } = createTracker();
  geolocation.watchPosition = () => {
    throw new Error("watch unavailable");
  };

  const pending = tracker.start();
  geolocation.getCalls[0].success(position());
  const result = await pending;
  assert.equal(result.ok, true);
  assert.equal(tracker.watchId, null);

  geolocation.clearWatch = () => {
    throw new Error("already gone");
  };
  tracker.watchId = 99;
  tracker.stop();
  assert.equal(tracker.watchId, null);
  assert.equal(tracker.status, LOCATION_STATUS.Stopped);
});
