# Decisions

Short log of decisions, with reasons, so they are not re-argued later. "Requirement" marks
something fixed by the project brief; "Decision" marks a choice that could be revisited.

| # | Item | Type | Detail |
| --- | --- | --- | --- |
| 1 | Unity 6000.6.8f1 (6.6) | Decision (user) | Chosen over the LTS stream by the project owner. Same version is pinned in Build Automation. |
| 2 | URP, portrait, `com.musbahi.leodisoutbreak`, product name `Leodis: Outbreak` | Requirement | From the brief. Checked by `Leodis > Setup > Validate Project Settings`. |
| 3 | iOS and Android both targeted | Decision | iOS is the primary test device (iPhone 17 Pro); Android is used to get a first cloud build running while Apple enrolment is pending. |
| 4 | Build Automation, no Mac | Requirement | Cloud-compiled and signed. Signing material is uploaded in the Unity Cloud dashboard only, never in Git or chat. |
| 5 | Input System only (`activeInputHandler: 1`) | Decision | Template default; UI Toolkit works with it through `InputSystemUIInputModule`. |
| 6 | UI Toolkit instead of uGUI | Decision | Layout and styling are plain text (UXML/USS), reviewable in Git and authorable without Inspector work. Replaced the first uGUI/TextMeshPro screen. |
| 7 | Source Serif 4 as the display font | Decision | University of Leeds uses Freight Text/Sans Pro, which is commercial. Source Serif 4 (SIL OFL) is a close free serif. Licence in `LICENSES/`. |
| 8 | Scene generated from code | Decision | `BootstrapSceneBuilder` builds the scene so set-up is reproducible and nothing depends on manual wiring. |
| 9 | Backend technology undecided; `IGameBackend` seam | Requirement + Decision | Brief forbids phone-as-server, Netcode, Relay, Unity multiplayer services or a dedicated Unity server "just because". The interface lets the demo run now and the real client slot in later. |
| 10 | Runner positions leave the backend only as reveals | Requirement | Hidden coordinates are protected server-side. The demo backend models the same boundary. |
| 11 | Stylised 2D radar before any 3D map | Decision | Cesium evaluation is postponed until the app runs on the iPhone, as the brief requires. |
| 12 | AR as an optional later mode | Decision (user) | AR Foundation (ARKit/ARCore) after the core loop works; "Requires ARKit support" stays off for baseline builds so the app installs on all devices. |
| 13 | Android: debug keystore, APK | Decision | Fastest route to a first on-device build. A release keystore is needed before any store upload. |
| 14 | Never `git add .` in this repo | Decision | A stray untracked file (`trap screen`) exists in the working copy; stage explicit paths. |
| 15 | Backend: Node.js in `server/`, zero runtime dependencies | Decision | The brief rules out Netcode, Relay, Unity multiplayer services and a dedicated Unity server. A small authoritative HTTP service is testable here, runs on any host without an install step, and keeps the hidden-coordinate rule on the server. |
| 16 | `POST /v1/sync` long poll instead of WebSockets | Decision | One request per second per player carries position up and snapshot down, works through free hosts and proxies, and needs no socket infrastructure. Measured at 250 simulated players: 250 req/s, zero errors, p95 38 ms. |
| 17 | Server is authoritative for roles, timers, reveals, captures, boundaries | Requirement | The phone sends intent and position only. A modified client cannot capture, reveal or survive by itself. |
| 18 | Bearer tokens, stored as SHA-256 hashes | Requirement | Returned once at create/join, compared in constant time. No passwords, no accounts, nothing personal beyond a display name. |
| 19 | JSON contains no nulls; `hasPosition` marks usable coordinates | Decision | Unity's `JsonUtility` cannot deserialise `null` into a numeric field and turns a null object into a default instance, so a null position would silently become `0,0`. Absent-meaning is carried by booleans and zero-valued numbers instead. |
| 20 | Practice mode: a solo start gets no hunters | Decision | Allows a full online loop to be field-tested by one person on one phone, which is exactly the next test that has to happen. Requested by the client automatically when the lobby has fewer than two players. |
| 21 | iOS player settings applied from an editor script as well as ProjectSettings | Decision | `PlayerSettings.iOS.locationUsageDescription` is required for the permission prompt and is invisible in normal code review; the menu item and its batch-mode entry point make it reproducible in Build Automation. |
| 22 | Free hosting blueprint (Render + Dockerfile) committed, not deployed | Decision | The repo can deploy with one click on a free plan. No hosting account was available to the project, so no live URL exists yet and the client keeps a placeholder default. |
| 23 | A browser play client is served by the game server at `/play` | Decision | It makes the game playable on any phone with a browser without an Apple account, an APK or a second deployment, and because it speaks the same HTTP contract as Unity, testing it tests the real server. |
| 24 | Static files come from a fixed allow-list, not a directory handler | Requirement | Only `/play`, `/play/app.js` and `/play/core.js` are routed. Nothing else on disk can be requested, so there is no path traversal to defend against and unknown paths keep the normal JSON 404. |
| 25 | The browser client keeps its own event log | Decision | `POST /v1/sync` returns only events newer than `lastSeq`, so a snapshot's `events` is a delta. Replacing the log with each delta blanked it on the next quiet poll. `mergeEventLog` folds deltas into a bounded, ordered log and is unit-tested. Found by driving the page in a browser, not by reading the code. |
| 26 | Android build finished with an editor script, mirroring iOS | Decision | `AndroidBuildSetup` applies the package identifier, minimum SDK and APK output, then builds `Builds/Android/LeodisOutbreak.apk`. Reproducible from a menu item or a Build Automation pre-build method, and no keystore is ever read or committed. |
| 27 | Server suite runs in GitHub Actions on Node 20 and 22 | Decision | Every push that touches `server/` runs the 60 tests, then boots the real server and fetches `/healthz`, `/play` and `/play/app.js`, so a start-up crash or a missing static file fails the build. |
| 28 | No synthetic positions in the browser client | Requirement (user) | The online game must be the real thing: the client uses `navigator.geolocation` only, a refused permission blocks play instead of substituting a position, and Start stays disabled until two players have joined. The former simulate control and its helper were deleted; `test/webclient.test.js` fails if "simulat" reappears in the client sources. |
