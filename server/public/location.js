// Real device location for the browser client.
//
// iOS Safari can stop delivering watchPosition callbacks after the screen locks, the tab is
// backgrounded, or the watch has been open for a while. This controller gets one explicit fix
// first (inside the tap that requested it), keeps a watch for movement, and rebuilds that watch
// when it goes quiet. It never invents a position: every fix here comes from the browser's
// Geolocation API.

const FIRST_FIX_OPTIONS = Object.freeze({
  enableHighAccuracy: true,
  maximumAge: 0,
  timeout: 20000,
});

const WATCH_OPTIONS = Object.freeze({
  enableHighAccuracy: true,
  maximumAge: 1000,
  timeout: 20000,
});

const RETRY_OPTIONS = Object.freeze({
  enableHighAccuracy: true,
  maximumAge: 0,
  timeout: 15000,
});

export const LOCATION_STATUS = Object.freeze({
  Idle: "idle",
  Requesting: "requesting",
  Searching: "searching",
  Watching: "watching",
  Denied: "denied",
  Unavailable: "unavailable",
  Timeout: "timeout",
  Insecure: "insecure",
  Unsupported: "unsupported",
  Stopped: "stopped",
});

export function locationErrorMessage(code, { secureContext = true } = {}) {
  if (!secureContext) {
    return "Location only works on an HTTPS page. Open the public https:// address, not a local HTTP address.";
  }

  if (code === 1) {
    return "Location is blocked for this site. On iPhone, allow Location Services for Safari Websites, then reload and tap Check location.";
  }
  if (code === 2) {
    return "Your phone cannot get a location fix. Turn on Location Services and Precise Location, then try again near a window or outdoors.";
  }
  if (code === 3) {
    return "GPS timed out. Move outdoors or near a window, then tap Check location again.";
  }
  return "Location is not available in this browser. Open the site in Safari or Chrome over HTTPS.";
}

export function describeLocationFix(fix) {
  if (!fix || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lon)) return "";
  const accuracy = Number.isFinite(fix.accuracy) ? Math.max(1, Math.round(fix.accuracy)) : null;
  const coordinates = fix.lat.toFixed(5) + ", " + fix.lon.toFixed(5);
  return accuracy === null ? coordinates : coordinates + " · ±" + accuracy + " m";
}

function validFix(position, now) {
  const coords = position && position.coords;
  if (!coords) return null;

  const lat = Number(coords.latitude);
  const lon = Number(coords.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;

  return {
    lat,
    lon,
    accuracy: Number.isFinite(Number(coords.accuracy)) ? Math.max(0, Math.round(coords.accuracy)) : 0,
    at: now,
  };
}

export class LocationTracker {
  constructor({
    geolocation,
    secureContext = true,
    onChange = () => {},
    onStatus = () => {},
    now = Date.now,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    watchdogMs = 30000,
    firstFixTimeoutMs = 35000,
    restartDelayMs = 3000,
    freshFixMs = 30000,
  } = {}) {
    this.geolocation = geolocation;
    this.secureContext = secureContext;
    this.onChange = onChange;
    this.onStatus = onStatus;
    // These wrappers matter in a browser: calling the bare `setTimeout` as `this.setTimer()`
    // changes its receiver and Chrome/Safari reject it with "Illegal invocation".
    this.now = () => now();
    this.setTimer = (callback, delay) => setTimer(callback, delay);
    this.clearTimer = (id) => clearTimer(id);
    this.watchdogMs = watchdogMs;
    this.firstFixTimeoutMs = firstFixTimeoutMs;
    this.restartDelayMs = restartDelayMs;
    this.freshFixMs = freshFixMs;

    this.status = LOCATION_STATUS.Idle;
    this.message = "";
    this.fix = null;
    this.lastFixAt = 0;
    this.watchId = null;
    this.active = false;
    this.startSettled = true;
    this.startPromise = null;
    this.hardTimer = null;
    this.watchdogTimer = null;
    this.restartTimer = null;
    this.refreshInFlight = false;
    this.initialErrorCode = null;
    this.lastResumeAt = 0;
  }

  /** Latest fix, but only while it is recent enough to represent where the player is now. */
  current() {
    if (!this.fix) return null;
    if (this.now() - this.lastFixAt > this.freshFixMs) return null;
    return { lat: this.fix.lat, lon: this.fix.lon, accuracy: this.fix.accuracy };
  }

  snapshot() {
    return {
      status: this.status,
      message: this.message,
      fix: this.current(),
      lastFixAt: this.lastFixAt || null,
    };
  }

  /**
   * Requests the first real fix. The geolocation call is made synchronously, so a tap handler
   * can call start() and iOS will still treat the permission prompt as part of that tap.
   */
  start() {
    if (this.startPromise && !this.startSettled) return this.startPromise;

    if (this.active && this.current()) {
      return Promise.resolve({ ok: true, fix: this.current(), status: this.status });
    }

    this._clearStartTimer();

    if (!this.secureContext) {
      this._fail(LOCATION_STATUS.Insecure, locationErrorMessage(0, { secureContext: false }));
      return Promise.resolve({ ok: false, code: LOCATION_STATUS.Insecure, message: this.message });
    }

    if (
      !this.geolocation ||
      typeof this.geolocation.getCurrentPosition !== "function" ||
      typeof this.geolocation.watchPosition !== "function"
    ) {
      this._fail(LOCATION_STATUS.Unsupported, locationErrorMessage(0));
      return Promise.resolve({ ok: false, code: LOCATION_STATUS.Unsupported, message: this.message });
    }

    this.active = true;
    this.startSettled = false;
    this.initialErrorCode = null;
    this._setStatus(LOCATION_STATUS.Requesting, "Checking location permission...");

    this.startPromise = new Promise((resolve) => {
      this.resolveStart = resolve;
    });

    this.hardTimer = this.setTimer(() => {
      if (this.startSettled) return;
      this._setStatus(
        LOCATION_STATUS.Timeout,
        "GPS is taking too long. Move outdoors or near a window, then tap Check location again."
      );
      this._finishStart(false, LOCATION_STATUS.Timeout, this.message);
    }, this.firstFixTimeoutMs);

    this._requestFirstFix();
    return this.startPromise;
  }

  /** Re-checks location and rebuilds the watch after iOS resumes the page. */
  resume() {
    if (!this.active || this.status === LOCATION_STATUS.Denied) return;
    if (this.now() - this.lastResumeAt < 5000) return;
    this.lastResumeAt = this.now();

    const stale = !this.current() || this.now() - this.lastFixAt > 8000;
    if (stale) {
      this._setStatus(LOCATION_STATUS.Searching, "Refreshing GPS after returning to the app...");
      this._restartWatch();
    }
    this._requestRefresh();
  }

  stop() {
    this.active = false;
    this._clearWatch();
    this._clearStartTimer();
    this._clearWatchdog();
    this._clearRestartTimer();
    this.refreshInFlight = false;
    this.fix = null;
    this.lastFixAt = 0;
    this._setStatus(LOCATION_STATUS.Stopped, "");
    if (!this.startSettled) {
      this._finishStart(false, LOCATION_STATUS.Stopped, "Location stopped.");
    }
  }

  _requestFirstFix() {
    try {
      this.geolocation.getCurrentPosition(
        (position) => this._handlePosition(position),
        (error) => this._handleInitialError(error),
        FIRST_FIX_OPTIONS
      );
    } catch {
      this._fail(
        LOCATION_STATUS.Unavailable,
        "This browser could not start location. Reload the page and try again."
      );
    }
  }

  _requestRefresh() {
    if (this.refreshInFlight || this.status === LOCATION_STATUS.Denied) return;
    this.refreshInFlight = true;

    try {
      this.geolocation.getCurrentPosition(
        (position) => {
          this.refreshInFlight = false;
          this._handlePosition(position);
        },
        (error) => {
          this.refreshInFlight = false;
          this._handleRefreshError(error);
        },
        RETRY_OPTIONS
      );
    } catch {
      this.refreshInFlight = false;
    }
  }

  _handlePosition(position) {
    const fix = validFix(position, this.now());
    if (!fix) {
      this._setStatus(LOCATION_STATUS.Searching, "The GPS fix was invalid. Still trying...");
      this._restartWatch();
      return;
    }

    this.fix = fix;
    this.lastFixAt = fix.at;
    this.initialErrorCode = null;
    this._setStatus(LOCATION_STATUS.Watching, "", fix);
    this.onChange(fix);
    this._ensureWatch();
    this._scheduleWatchdog();
    this._clearRestartTimer();

    if (!this.startSettled) {
      this._finishStart(true, null, "");
    }
  }

  _handleInitialError(error) {
    const code = error && Number(error.code);

    if (code === 1) {
      this._deny();
      return;
    }

    // Permission was granted but there is no fix yet. Start the watch now so a fix can still
    // arrive before the hard timeout; do not let the player into a location game without one.
    this.initialErrorCode = code || LOCATION_STATUS.Unavailable;
    this._setStatus(
      LOCATION_STATUS.Searching,
      code === 3
        ? "Waiting for a GPS fix. Move outdoors or near a window..."
        : locationErrorMessage(code)
    );
    this._ensureWatch();
    this._scheduleRestart();
  }

  _handleWatchError(error) {
    const code = error && Number(error.code);

    if (code === 1) {
      this._deny();
      return;
    }

    this._setStatus(
      LOCATION_STATUS.Searching,
      code === 3 ? "GPS signal paused. Reconnecting..." : locationErrorMessage(code)
    );
    this._clearWatch();
    this._scheduleRestart();

    if (!this.startSettled && code === 2) {
      // Keep the initial request pending for the full timeout: some phones return POSITION_
      // UNAVAILABLE immediately while the GPS is still warming up.
      this._requestRefresh();
    }
  }

  _handleRefreshError(error) {
    const code = error && Number(error.code);
    if (code === 1) {
      this._deny();
      return;
    }
    if (this.status !== LOCATION_STATUS.Denied) {
      this._setStatus(
        LOCATION_STATUS.Searching,
        code === 3 ? "GPS is still waking up..." : locationErrorMessage(code)
      );
    }
  }

  _deny() {
    this.active = false;
    this._clearWatch();
    this._clearStartTimer();
    this._clearWatchdog();
    this._clearRestartTimer();
    this._setStatus(LOCATION_STATUS.Denied, locationErrorMessage(1, { secureContext: this.secureContext }));
    if (!this.startSettled) {
      this._finishStart(false, LOCATION_STATUS.Denied, this.message);
    }
  }

  _fail(status, message) {
    this.active = false;
    this._clearWatch();
    this._clearStartTimer();
    this._clearWatchdog();
    this._clearRestartTimer();
    this._setStatus(status, message);
    if (!this.startSettled) {
      this._finishStart(false, status, message);
    }
  }

  _ensureWatch() {
    if (!this.active || this.watchId !== null) return;

    try {
      this.watchId = this.geolocation.watchPosition(
        (position) => this._handlePosition(position),
        (error) => this._handleWatchError(error),
        WATCH_OPTIONS
      );
    } catch {
      this.watchId = null;
      this._scheduleRestart();
    }
  }

  _restartWatch() {
    if (!this.active) return;
    this._clearWatch();
    this._ensureWatch();
    this._requestRefresh();
  }

  _clearWatch() {
    if (this.watchId === null) return;
    try {
      this.geolocation.clearWatch(this.watchId);
    } catch {
      // The watch is already gone; dropping the id is all that remains.
    }
    this.watchId = null;
  }

  _scheduleWatchdog() {
    this._clearWatchdog();
    this.watchdogTimer = this.setTimer(() => {
      this.watchdogTimer = null;
      if (!this.active) return;
      if (!this.current()) {
        this._setStatus(LOCATION_STATUS.Searching, "GPS went quiet. Reconnecting...");
      }
      // Rebuild the watch even if the last fix is recent: iOS can leave a watch alive while it
      // silently stops delivering updates, and a fresh watch is the reliable recovery.
      this._restartWatch();
    }, this.watchdogMs);
  }

  _scheduleRestart() {
    if (!this.active || this.restartTimer !== null) return;
    this.restartTimer = this.setTimer(() => {
      this.restartTimer = null;
      if (this.active) this._restartWatch();
    }, this.restartDelayMs);
  }

  _clearWatchdog() {
    if (this.watchdogTimer !== null) {
      this.clearTimer(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  _clearRestartTimer() {
    if (this.restartTimer !== null) {
      this.clearTimer(this.restartTimer);
      this.restartTimer = null;
    }
  }

  _clearStartTimer() {
    if (this.hardTimer !== null) {
      this.clearTimer(this.hardTimer);
      this.hardTimer = null;
    }
  }

  _finishStart(ok, code, message) {
    if (this.startSettled) return;
    this.startSettled = true;
    this._clearStartTimer();
    if (ok) {
      this.resolveStart({ ok: true, fix: this.current(), status: this.status });
    } else {
      this.resolveStart({ ok: false, code, message });
    }
  }

  _setStatus(status, message, fix = this.fix) {
    this.status = status;
    this.message = message;
    this.onStatus({ status, message, fix, lastFixAt: this.lastFixAt || null });
  }
}
