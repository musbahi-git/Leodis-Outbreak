# Leodis: Outbreak

A private outdoor manhunt game for Leeds city centre and the University of Leeds.
Players are **runners** or **hunters**. Hunters receive periodic location reveals.
Captured runners become hunters.

- Long-term capacity target: 250 simultaneous players.
- First playable target: 10–20 players in one bounded area.
- Priority: a finished, demonstrable small version before a large platform.
- Proximity warnings for the hunted, on screen and by Web Push ('A zombie is nearby!').
- Prize winners, best zombie and last survivor.

## Status

| Milestone | State |
| --- | --- |
| Unity project, Git, GitHub, Build Automation linked | Done |
| Bootstrap screen (title, `Ready` → `Started`) | Done, rebuilt on UI Toolkit |
| On-device Unity demo mode with synthetic players, reveals, captures, real Leeds vector map | Implemented and covered by editor checks, awaiting device test |
| Authoritative game server (226 tests, 300-player local load test) | Done, live on Render's free tier; 100 players pass a deployed load test, 250 need a larger instance |
| Browser play client at `/play`, served by the game server | Working: hosted, joined, ran a solo playtest, played and ended in a real browser |
| Proximity alerts for the hunted (60 m, 30 s cooldown) | Implemented and verified against the live server: banner, vibration, Web Push and a Unity HUD warning; delivery to a physical phone not yet observed |
| Shareable invite links | Code prefill verified in a real browser; native share sheet not yet exercised on an iPhone |
| Installable iPhone Home Screen app (web app, not a native binary) | Manifest, full-screen metadata and icons served and tested; physical iPhone install not yet observed |
| Real 3D Leeds map in the browser client | Working: OpenStreetMap building extrusions, terrain, landmarks, route and compass rendered at true coordinates |
| Server-checked admin panel | Working: passcode login, game creation, settings, start/end and admin lock |
| Server tests in GitHub Actions (Node 20 and 22) | Workflow updated to install `ioredis` and run a real Redis 7.0.15 service; the verified local run is 226 passing |
| Unity online client: host/join, GPS, long-poll sync, practice mode | Written, compiled and covered by editor checks; not device-tested |
| Android build: one-click APK menu, see `docs/ANDROID-RELEASE.md` | Built locally: arm64 debug APK, package and signature checked; not installed or launched |
| Server deployed with a public URL | Live at <https://leodis-outbreak.onrender.com> (free tier, so it sleeps when idle) |
| First Android cloud build | Next |
| First iOS cloud build | Blocked on Apple Developer Program enrolment, see `docs/IOS-RELEASE.md` |
| Cesium or authored 3D map inside Unity | Later; the browser client already uses real geodata, see `docs/ROADMAP.md` |
| Redis multi-instance server path | Implemented and tested locally with two real Node processes against Redis 7.0.15; the live Render service remains single-instance and the failure, hosted and 250-player load gates are not yet passed |

Native iOS work is paused until the Apple Developer account is available. The browser playtest
stays live at <https://leodis-outbreak.onrender.com/play>. Render's free tier sleeps after
15 idle minutes, so the first visit may take up to half a minute to wake. The server and browser
client remain under active development; the next native step is a signed iOS build (see
`docs/IOS-RELEASE.md`), then device testing of the checklist in `docs/APP-SPEC.md`.

Nothing in the Unity client has run on a phone or been visually reviewed on a device. The
project compiles in batch mode: the headless logic check passes 299 checks, the UI contract
check finds no problems across 82 elements, and the EditMode (2/2) and PlayMode (6/6) suites
pass. The browser client at `/play` has been driven end to end in Chrome — hosted, joined from
a second tab, started, played with real browser geolocation, ended — and separately ran a solo
playtest from a controlled Leeds location, including automatic recovery after a location-watch
timeout. The server and the HTTP contract it shares with Unity are therefore exercised by a
real browser client. The 3D map was inspected close-up at Leeds city centre: real building
extrusions, terrain and street labels rendered, with 42 buildings in view and 24 above 25 m.
A debug-signed arm64 Android APK has been built, and its package metadata, v2 signature and zip
alignment verified with Android build-tools 36.0.0. It has not been installed or launched, because
no Android device was attached. Treat the Unity client as compiled and editor-tested, not
device-proven.

The browser client also carries a web app manifest, full-screen display metadata and 192, 512,
maskable and Apple touch icons, so Safari can add it to the iPhone Home Screen as an app-like
window. It is still a web app rather than a native IPA, and the installed flow has not been
observed on a physical iPhone. See [`docs/IPHONE-PLAYTEST.md`](docs/IPHONE-PLAYTEST.md) for the
install steps and the iOS 26 installed-web-app location caveat.

The browser map is real OpenStreetMap geometry, not hand-modelled or photorealistic art. There is
no free, keyless source of a photorealistic Leeds mesh; Google's Photorealistic 3D Tiles need a
billed API key. The map therefore uses OpenFreeMap vector tiles, OpenStreetMap building footprints
and heights, Copernicus elevation and an OSRM road route, all at their real coordinates.

## Tech

- Unity **6000.6.8f1** (Unity 6.6), Universal Render Pipeline, Input System, UI Toolkit.
- Player app: Unity + C#. Portrait only. Bundle id `com.musbahi.leodisoutbreak`.
- Builds: Unity Build Automation (cloud). No local Xcode or Mac required.
- Backend: Node.js 20 in `server/`, with one pinned runtime dependency (`ioredis`) for the optional
  Redis shared store. Authoritative for roles, timers, reveals, captures and boundaries. HTTP long
  poll at 1 Hz. Dockerfile and a Render blueprint included. See `docs/SERVER.md`.
- The app talks to an `IGameBackend`: `LocalDemoBackend` for the offline demo,
  `RemoteBackend` for an online game. The UI cannot tell them apart.
- Browser map: MapLibre GL JS 5.24.2 (vendored, no CDN), OpenFreeMap dark vector tiles built
  from OpenStreetMap, OSRM road routing and Copernicus terrain tiles. No API key or paid map
  service is required. Data credits are shown with the map and in `docs/SERVER.md`.

## Project layout

```
Assets/_Project/
  Scenes/Bootstrap.unity        startup scene (generated by Leodis > Setup > Rebuild Bootstrap Scene)
  Scripts/Runtime/              LeodisOutbreak.Runtime assembly
    Core/GameModel.cs           roles, phases, SessionView, SessionConfig, IGameBackend
    Demo/LocalDemoBackend.cs    synthetic players, reveals, captures (device-only, no network)
    Net/RemoteBackend.cs        HTTP client: join, host, sync, start, end
    Net/RemoteDtos.cs           [Serializable] mirrors of the server's JSON
    Net/Json.cs                 hand-built request bodies, invariant culture
    Net/GameConfig.cs           server URL
    Location/LocationProvider.cs  GPS wrapper with accuracy filtering
    UI/RadarView.cs             real Leeds vector map with route, landmarks and play area
    UI/ScreenSwitcher.cs        animated screen transitions
    GameApp.cs                  app entry point, binds UI to the backend
  Scripts/Editor/               LeodisOutbreak.Editor assembly (scene builder, validation, iOS settings)
  UI/Bootstrap.uxml / .uss      interface layout and styling
  UI/LeodisTheme.tss            UI Toolkit theme (imports the default runtime theme)
  Fonts/SourceSerif4.ttf        Source Serif 4 (OFL), stand-in for the University of Leeds serif
server/                         game server (Node.js, optional Redis shared store), browser client and tests
  public/                       browser play client served at /play
  test/                         unit, API and browser-client tests
.github/workflows/              server test CI
docs/                           architecture, server API, roadmap, decisions, workflow, iOS release
```

## Run it

### The app

1. Open the project in Unity 6000.6.8f1 and wait for scripts to compile.
2. Menu **Leodis > Setup > Rebuild Bootstrap Scene** (one-off after pulling, or whenever the
   scene should be regenerated). This creates the camera, event system, UI document and
   panel settings and sets Bootstrap as the only build scene.
3. Press Play. Tap **Start**: the status changes to `Started`, then the demo session begins.
4. **Leodis > Setup > Validate Project Settings** reports identifier, orientation and scene problems.
5. **Leodis > Setup > Apply iOS Player Settings** writes the location permission text and can be
   used as a Build Automation pre-build step.
6. **Leodis > Build > Android APK** writes `Builds/Android/LeodisOutbreak.apk` once Android Build
   Support is installed. **Leodis > Build > iOS Xcode Project** does the same for iOS.

### The server

```bash
cd server
npm ci
TEST_REDIS_URL=redis://127.0.0.1:6379 node --test test/   # 226 tests with real Redis
node src/index.js        # http://localhost:8080
```

Open <http://localhost:8080/play> for the browser client: enter a name, host a game, and the
six-character code appears in the lobby. It is served by the game server itself, so it needs no
separate deployment and no App Store or signing step. The same client is live at
<https://leodis-outbreak.onrender.com/play>. For the iPhone routes, including Safari location
settings and the installable Home Screen app, see
[`docs/IPHONE-PLAYTEST.md`](docs/IPHONE-PLAYTEST.md).

The home screen also has an **Admin** button. It opens a passcode screen; the server checks the
code and returns a short-lived admin token. From the panel you can create a game with a Leeds
area preset, duration, reveal interval, capture radius and hunter count, then start or end it.
The development default passcode is `LETSGO`; set `ADMIN_CODE` to a strong value for any real
event. The passcode is never shipped to the browser.

Then set the server address on the `App` object in the Bootstrap scene (**Server Url Override**),
or change `GameConfig.DefaultServerUrl`. Host a game to get a six-character code, and join that
code from a second device. A normal hunt needs two players, so the browser client keeps Start
disabled until then. The separate **Playtest here** button creates a real solo server game at the
current location with no hunters, which is the supported one-phone test. The Unity client has a
practice path too; it is compiled and covered by editor checks, but not device-tested.

The phone cannot reach `localhost`, and iOS blocks plain HTTP unless **Allow downloads over HTTP**
is enabled for a debug build, so the realistic first online test is the deployed HTTPS server or
a local server reached over the LAN. `docs/SERVER.md` covers both, including deployment.

## Docs

- `docs/ARCHITECTURE.md` — how the app and server are structured and why hidden runner positions never leave the server.
- `docs/SERVER.md` — API reference, configuration, deployment and load-test numbers.
- `docs/MULTI-INSTANCE.md` — shared Redis session-store design and the implemented two-instance server path, including what remains before deployment.
- `docs/TWO-INSTANCE-TEST-PLAN.md` — the full real-process, real-Redis two-instance gate; the basic two-process regression passes, while the complete failure and hosted cases remain outstanding.
- `docs/IPHONE-PLAYTEST.md` — the Safari route, installable Home Screen app, iPhone location settings and native-build options.
- `docs/IOS-RELEASE.md` — the exact Apple account, signing and install steps, and what they cost.
- `docs/ANDROID-RELEASE.md` — the APK build routes, install steps and cleartext-HTTP note.
- `docs/ROADMAP.md` — checkpoints from the project brief, in order.
- `docs/DECISIONS.md` — decisions taken so far, with reasons.
- `docs/WORKFLOW.md` — Git, cloud build and iOS/Android signing workflow.

## Licences

Source Serif 4 is licensed under the SIL Open Font License 1.1 (`LICENSES/SourceSerif4-OFL.txt`).
