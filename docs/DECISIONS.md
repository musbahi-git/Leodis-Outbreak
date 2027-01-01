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
