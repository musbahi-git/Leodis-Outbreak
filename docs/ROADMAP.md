# Roadmap

Ordered checkpoints taken from the project brief. Each one should end with something that can
be demonstrated. Do not let UI polish or architecture planning delay the next working build.

Native iOS work is paused until the Apple Developer account is available. The browser playtest
stays live at <https://leodis-outbreak.onrender.com/play>, and server work continues; native
device steps wait for the signed iOS build.

## 0. Foundations — done

- Unity 6000.6.8f1 project (URP, portrait, `com.musbahi.leodisoutbreak`), Git + GitHub.
- Unity Cloud project linked, Build Automation connected to GitHub (SSH deploy key).
- Android build target configured (debug keystore, APK), plus a one-click APK menu in
  `AndroidBuildSetup.cs`. iOS target created but blocked on
  Apple credentials.

## 1. Minimal app on a phone — in progress

- [x] Title "Leodis: Outbreak", status "Ready", one button → "Started".
- [x] Rebuilt on UI Toolkit with a generated scene.
- [x] Local Android debug APK built and statically verified: arm64-v8a, package
      `com.musbahi.leodisoutbreak`, min SDK 26, v2 debug signature and zip alignment. Not installed
      or launched; no Android device was attached.
- [ ] First Android cloud build downloaded and launched on a device.
- [ ] Apple Developer Program enrolment (US$99/year; the student fee waiver does not cover
      individuals). Then: distribution certificate (.p12) + ad-hoc provisioning profile with the
      iPhone 17 Pro UDID, uploaded to Build Automation (never into Git or chat).
- [ ] First iOS cloud build installed on the iPhone.

## 2. Demo mode — implemented, needs device verification

- [x] Synthetic runners and hunters, periodic reveals, captures that convert runners to hunters,
      timer, end states.
- [x] Real 2D Leeds vector map with the surveyed route, 17 landmarks, the live play-area circle
      and stale-reveal rings; projection, label layout and the UXML tree are covered by editor
      checks.
- [ ] Verify on Android and iPhone: frame rate, readability in sunlight, tap targets.

## 3. Map — browser 3D and Unity 2D vector map done, Unity 3D later

- [x] Real 2D vector map in Unity, built from the browser client's OpenStreetMap and OSRM data:
      20.7 km route, 17 landmarks with elevations, readable collision-free labels and real
      play-area placement. No tiles or network requests. Not yet seen on a phone.
- [x] Real 3D map in the browser client: MapLibre GL JS, OpenStreetMap building extrusions from
      OpenFreeMap, Copernicus terrain and hillshade, 17 verified landmarks, real OSRM route and
      a rotating compass. No API key and no invented geometry.
- [x] Inspect it at city-centre zoom: 42 building extrusions rendered, 24 above 25 m, with real
      street labels and terrain. This is real building massing, not photorealistic art.
- Evaluate Cesium for Unity on a small area around the University of Leeds (Parkinson Building
  area as origin). Check actual coverage and quality before promising anything; the real 2D
  vector map is already the fallback if 3D costs too much phone performance.
- Compare: Cesium 3D Tiles vs the browser MapLibre approach vs the current 2D vector map. Pick
  based on phone rendering performance and readability.
- Add Cesium to Unity only after milestone 1 is complete on the iPhone. The browser map already
  gives a real 3D view without waiting for an App Store build.

## 4. Location — browser controller tested, native clients unverified on device

- [x] Foreground location behind `LocationProvider` (`Input.location`, 5 m / 1 s updates,
      fixes worse than 75 m rejected, explicit denied/disabled states).
- [x] Browser real-GPS controller with a first-fix requirement, explicit permission/timeout/
      insecure-context errors, a 30 s watch rebuild, stale-fix rejection and resume refresh.
      Verified in controlled Chrome at a Leeds position, including recovery after a watch timeout.
- [ ] Verify the browser controller and location prompt on a physical iPhone in Safari.
- [ ] Measure update freshness and battery drain on the iPhone.
- [ ] Investigate what is possible when the screen is locked on iOS (background location
      permission, "Always" authorisation, limits imposed by the OS). Do not promise uninterrupted
      background tracking or exact update intervals.
- [ ] Measure reconnect behaviour after the app is suspended.

## 5. Backend and one complete small-group loop — server and browser client done, Unity client unverified

- [x] Backend chosen: authoritative Node.js service in `server/`, no framework and one pinned
      runtime dependency (`ioredis`); the default file store needs no external service. Owns hidden
      runner coordinates, reveals, captures, boundaries and disconnects. 226 tests passing against
      real Redis 7.0.15; API and deployment documented in `docs/SERVER.md`.
- [x] `RemoteBackend : IGameBackend`, plus join/host UI on the home screen. Lobby, roles, start,
      reveals, captures, end, practice mode for a solo field test.
- [x] Browser play client at `/play`, served by the server itself. A full loop was driven in
      Chrome: host, second player joins by code, start, real browser geolocation, end. A separate
      solo playtest was driven from a controlled Leeds location, including location-watch recovery.
      The GitHub Actions workflow targets Node 20 and 22 with a real Redis 7.0.15 service; the
      226-test suite has been run locally, not on the updated workflow.
      A host can share an invite link that prefills the code, and the code prefill was verified in
      a real browser. The native iOS share sheet has not been exercised on a physical iPhone.
- [x] Deploy the server to a host and put the real URL in `GameConfig.DefaultServerUrl`.
      Live at `https://leodis-outbreak.onrender.com` on Render's free tier; it sleeps when idle.
- [x] Server-checked admin panel at `/play`: passcode login, game creation with Leeds area and
      rule settings, start and end controls. The default `LETSGO` passcode must be overridden
      with `ADMIN_CODE` for a real event.
- [x] Compile in Unity; the logic, UI contract, EditMode and PlayMode checks run in batch mode.
- [ ] Field test with a small group in a bounded campus area.

## 6. Scale and AR

- [x] Local load test: 250 load-test players, 250 sync requests per second, zero errors,
      p95 38 ms; a later run at 300 players held 300 requests per second with p95 26 ms (see
      `docs/SERVER.md`).
- [x] Deployed load test on Render's free instance: 100 players held 100 syncs per second with zero
      errors and p95 505 ms; 250 players fell to 122 syncs per second at p95 2.8 s, so the free plan
      does not meet the 250-player target at 1 Hz.
- [x] Design a shared session store and multi-instance backend: Redis-compatible authoritative
      sessions, per-session locking and compare-and-set, cross-instance long polls and tick leases
      (see [`MULTI-INSTANCE.md`](MULTI-INSTANCE.md)).
  - Two-instance test plan written: [`TWO-INSTANCE-TEST-PLAN.md`](TWO-INSTANCE-TEST-PLAN.md).
- [x] Implement the Redis shared store and server multi-instance path. A local test starts two real
      `node src/index.js` processes against Redis 7.0.15 and verifies cross-process create, join,
      start, sync, long polling and admin authentication. The full suite passes 226 tests with 100%
      line coverage.
- [ ] Pass the complete two-instance failure and recovery cases, hosted Render smoke and 250-player
      load test before raising the live instance count. The live service remains single-process and
      file-backed today.
- Optional AR mode (AR Foundation with ARKit/ARCore providers): hunters "blink through walls"
  using only data the backend is allowed to reveal. Baseline builds keep "Requires ARKit
  support" off.
