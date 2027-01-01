# Roadmap

Ordered checkpoints taken from the project brief. Each one should end with something that can
be demonstrated. Do not let UI polish or architecture planning delay the next working build.

## 0. Foundations — done

- Unity 6000.6.8f1 project (URP, portrait, `com.musbahi.leodisoutbreak`), Git + GitHub.
- Unity Cloud project linked, Build Automation connected to GitHub (SSH deploy key).
- Android build target configured (debug keystore, APK), plus a one-click APK menu in
  `AndroidBuildSetup.cs`. iOS target created but blocked on
  Apple credentials.

## 1. Minimal app on a phone — in progress

- [x] Title "Leodis: Outbreak", status "Ready", one button → "Started".
- [x] Rebuilt on UI Toolkit with a generated scene.
- [ ] First Android cloud build downloaded and launched on a device.
- [ ] Apple Developer Program enrolment (US$99/year; the student fee waiver does not cover
      individuals). Then: distribution certificate (.p12) + ad-hoc provisioning profile with the
      iPhone 17 Pro UDID, uploaded to Build Automation (never into Git or chat).
- [ ] First iOS cloud build installed on the iPhone.

## 2. Demo mode — implemented, needs device verification

- [x] Synthetic runners and hunters, periodic reveals, captures that convert runners to hunters,
      timer, end states.
- [x] Stylised 2D map with stale-reveal rings.
- [ ] Verify on Android and iPhone: frame rate, readability in sunlight, tap targets.

## 3. Map experiment

- Evaluate Cesium for Unity on a small area around the University of Leeds (Parkinson Building
  area as origin). Check actual coverage and quality before promising anything; a simplified
  stylised map is acceptable and may be preferable.
- Compare: Cesium 3D Tiles vs stylised extruded footprints (OpenStreetMap data) vs the current
  2D radar. Pick based on phone rendering performance and readability.
- Add Cesium only after milestone 1 is complete on the iPhone.

## 4. Location on iOS and Android — client written, unverified on device

- [x] Foreground location behind `LocationProvider` (`Input.location`, 5 m / 1 s updates,
      fixes worse than 75 m rejected, explicit denied/disabled states).
- [ ] Measure update freshness and battery drain on the iPhone.
- [ ] Investigate what is possible when the screen is locked on iOS (background location
      permission, "Always" authorisation, limits imposed by the OS). Do not promise uninterrupted
      background tracking or exact update intervals.
- [ ] Measure reconnect behaviour after the app is suspended.

## 5. Backend and one complete small-group loop — server and browser client done, Unity client unverified

- [x] Backend chosen: authoritative Node.js service in `server/`, zero runtime dependencies.
      Owns hidden runner coordinates, reveals, captures, boundaries and disconnects. 60 tests
      passing; API and deployment documented in `docs/SERVER.md`.
- [x] `RemoteBackend : IGameBackend`, plus join/host UI on the home screen. Lobby, roles, start,
      reveals, captures, end, practice mode for a solo field test.
- [x] Browser play client at `/play`, served by the server itself. A full loop was driven in
      Chrome: host, second player joins by code, start, real browser geolocation, end. Tests run in
      GitHub Actions on Node 20 and 22.
- [ ] Deploy the server to a host and put the real URL in `GameConfig.DefaultServerUrl`
      (blueprint committed; needs a hosting account).
- [ ] Compile in Unity, then field test with a small group in a bounded campus area.

## 6. Scale and AR

- [x] Local load test: 250 simulated players, 250 sync requests per second, zero errors,
      p95 38 ms; a later run at 300 players held 300 requests per second with p95 26 ms (see
      `docs/SERVER.md`).
- [ ] Repeat the load test against the deployed host, and decide whether a second instance or a
      shared session store is ever needed. Today sessions live in one process.
- Optional AR mode (AR Foundation with ARKit/ARCore providers): hunters "blink through walls"
  using only data the backend is allowed to reveal. Baseline builds keep "Requires ARKit
  support" off.
