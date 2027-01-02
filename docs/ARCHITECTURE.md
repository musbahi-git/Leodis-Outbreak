# Architecture

## Goal of this stage

Ship a small, polished, demonstrable app quickly while keeping clean seams for the real map and
AR. The offline demo, the online client and the authoritative server all exist in the
repository today. The demo runs in the editor; the online path has been exercised against a
local server with automated tests. Neither has been on a phone yet.

## Layers

```
UI (UI Toolkit)            Bootstrap.uxml / Bootstrap.uss / RadarView / ScreenSwitcher
        │  reads SessionView, sends intents (start / end / reset / join / host)
GameApp (MonoBehaviour)    owns one IGameBackend, ticks it, renders SessionView
        │
IGameBackend               interface: StartSession, EndSession, ResetToLobby, Tick, View, ViewChanged
        │
LocalDemoBackend           on-device simulation, no network, no location
RemoteBackend              HTTP client for server/, owns LocationProvider, polls /v1/sync
        │
server/                    authoritative game server (Node.js, optional Redis shared store)
```

The UI depends only on `SessionView` and `IGameBackend`. `GameApp` switches which backend is
active with a single subscription swap, so the same screens drive the offline demo and a real
online game.

## Trust boundary

The brief requires that hidden runner coordinates are protected server-side and never sent to
hunters. Both backends enforce it, and only the server's copy matters online:

- `server/src/session.js` builds every snapshot per viewer in `snapshotFor` / `_playerView`.
  Your own position is live, hunters are public, and another runner's position is sent only
  after a reveal and then frozen at the revealed point until the next one.
- `LocalDemoBackend` mirrors the rule so the demo behaves like the real game.
- The client never receives data it is not allowed to show, so a modified app cannot reveal
  runner positions.

Tokens are bearer secrets returned once at creation or join. The server stores only SHA-256
hashes and compares them in constant time.

## Session model

- `SessionPhase`: `Lobby → Running → Ended`.
- `SessionOutcome`: `RunnersSurvived` (timer ran out), `AllRunnersCaptured`, `Aborted`.
- Capture rule: a hunter within `CaptureRadiusMetres` of a runner's true position captures the
  runner; the runner's role flips to `Hunter`.
- Reveals: every `RevealIntervalSeconds` the server publishes the position of every free runner.
  The first reveal is published at session start.
- A solo start is allowed and treated as practice: no hunters are assigned, so the game can be
  field-tested by one person.

Online, all of the above is decided by the server on a 500 ms tick. The phone sends its GPS
position and its intent, and renders whatever comes back. The client has no authority over
timers, roles, captures or boundaries.

## Server

`server/` is plain Node.js with one pinned runtime dependency (`ioredis`) and no build step, so it
runs anywhere Node 20 runs. The default file store needs no external service; Redis is only used
when `SESSION_STORE=redis`. `docs/SERVER.md` is the API reference and the deployment guide.

- `src/session.js` — the game engine. Join, start, tag, tick, reveal, boundary eliminations,
  anti-teleport checks, per-viewer snapshots, JSON round-tripping.
- `src/store.js` — sessions in memory, periodic checksummed snapshot to `DATA_DIR/state.json`,
  with `state.json.bak` holding the previous verified generation for corruption recovery.
- `src/http.js` — JSON API, a small HTML status page, and the browser client at `/play`. `POST /v1/sync` is a long poll: if
  nothing has changed it holds the request for up to 25 s, so the lobby and HUD update the
  moment something happens without polling in a tight loop.
- `src/index.js` — wiring, tick loop, persistence loop, graceful shutdown.
- `public/` — the browser play client: `index.html`, the installable-app manifest and icons,
  `app.js`, `location.js`, a dependency-free `core.js` of pure helpers, the Leeds map data
  (`leeds.js`, `leeds-route.js`, `leeds-map.js`) and vendored MapLibre GL JS. Served from the same
  origin as the API by an explicit allow-list, so there is no CORS layer and no separate front-end
  deployment.
- `test/` — 226 tests covering geometry, the session engine, the HTTP API, browser location
  recovery, the browser client, ranging, the installable app manifest and the Redis shared store.
- `tools/loadtest.js` — load-test players for local or deployed load checks.

The default file store keeps sessions in one process, so a file-backed deployment must run as a
single instance. `SESSION_STORE=redis` is implemented in the server for a shared Redis/Valkey
session store, shared admin auth, cross-instance long polls and tick leases. It passed a local
two-process test against Redis 7.0.15; the live Render deployment is still single-instance and
file-backed, and the full failure, hosted and load gates are outstanding. See
[`MULTI-INSTANCE.md`](MULTI-INSTANCE.md).

## Two clients, one contract

The Unity client and the browser client are both thin renderers of the same snapshots. Neither
decides a role, a reveal, a capture or a boundary elimination; they send position and intent and
draw what comes back. That is deliberate: the browser client is not a prototype with its own
rules, it is a second user of the production API, so testing it exercises the server the Unity
client will talk to. It uses only the browser's real geolocation API: a refused permission blocks
play rather than sending a substitute position, because a location game where a player can appear
elsewhere is not the game. The explicit **Playtest here** button creates a one-player practice
session on the real server at the current position, so a single phone can exercise the full loop
without pretending that a second player exists. `test/webclient.test.js` pins the parts of the
contract the page depends on, including the request sequence it performs.

The browser client keeps its own event log because `POST /v1/sync` returns only events newer
than the caller's `lastSeq`; a snapshot's `events` array is a delta, not the whole history. Unity
does the same. A client that replaced its log with each delta would blank the log on the next
quiet poll.

## Browser 3D map

The browser game screen renders Leeds with MapLibre GL JS. It is a real geographic scene, not a
schematic: the camera starts over the whole route and can follow the player or return to the
route overview. Every object is positioned by longitude and latitude.

- **Buildings** are OpenStreetMap footprints extruded to their recorded heights, supplied by the
  OpenFreeMap vector tiles. The map adds its own `leeds-buildings-3d` layer from the tile
  `building` source layer, using `render_height`/`render_min_height` where present. This gives
  real building massing for the university, city centre and route corridor, though it is not a
  photorealistic mesh.
- **Terrain** comes from the public Copernicus DEM terrarium tiles. MapLibre uses them as a
  raster DEM for displacement and adds a hillshade layer, so the map follows real elevation
  rather than a flat plane.
- **Landmarks** are 17 verified Leeds places with coordinates and elevations in `leeds.js`,
  rendered as coloured points and labels.
- **The route** is a real OSRM driving route through the landmark sequence in `leeds-route.js`:
  1,456 points and 20,664 m of road geometry, not straight lines between pins.
- **The play area** is a geodesic circle around the session centre, drawn as a polygon in real
  coordinates so it stays correct on the map.
- **The compass** is an HTML overlay above the map's top-right corner. It rotates from MapLibre's
  bearing and shows the cardinal point and degrees; it is deliberately not clipped to the map
  frame.

MapLibre is vendored under `public/vendor/`, so play does not depend on a CDN or a third-party
script at runtime. The map still needs network access for tiles and terrain. Credits for
OpenStreetMap, OpenFreeMap and Copernicus appear directly below the map; full data-source notes
are in `docs/SERVER.md`.

## Unity 2D vector map

The Unity HUD now draws a real 2D vector map in `RadarView`. The verified 20.7 km OSRM route,
17 OpenStreetMap landmarks and their Copernicus DEM elevations are baked into
`LeedsMapData.cs`, so the map needs no tiles, no network request and no new package. The route
is simplified at a 2 m tolerance, and every point is projected with the same local
equirectangular frame the network layer uses for player positions. Landmark labels use a
deterministic collision layout at a readable 22 px, the play-area circle is drawn from the
snapshot's real centre and radius, and player marks are offset from that centre in real local
metres. The browser client keeps the full 3D map because it can be tested and shipped without an
App Store build; the Unity map has been checked in the editor, not yet on a phone.

## Client networking

- `Net/Json.cs` builds request bodies by hand, with invariant culture number formatting, so no
  reflection or third-party JSON library is involved.
- `Net/RemoteDtos.cs` mirrors the server's response fields with `[Serializable]` classes.
  Field names are camelCase because `JsonUtility` matches JSON keys to field names exactly.
- The server never sends `null` for a number or an object. `hasPosition` says whether a position
  is meaningful and `positionIsLive` says whether it is current, because `JsonUtility` cannot
  deserialise `null` into a `float` and turns a null object into a default instance.
- `RemoteBackend` posts the player's position with each sync, applies the returned snapshot and
  ends polling on a 401 so a dead session degrades to a clear status message rather than a loop
  of failing requests.

## Location

`Location/LocationProvider.cs` wraps `Input.location`: it requests 5 m / 1 s updates, rejects
fixes with no timestamp, zero coordinates or worse than 75 m accuracy, and exposes a small state
machine (`Idle`, `Starting`, `Running`, `Denied`, `Disabled`). The demo never asks for location;
only the online path does. Denying permission leaves the app usable offline.

The browser client has its own controller in `public/location.js`. It calls
`getCurrentPosition` directly from the first user action before opening `watchPosition`, so iOS
sees the permission request in a user-gesture context. It enforces a 35 s first-fix limit,
rebuilds a watch that goes quiet for 30 s, rejects stale fixes, and refreshes on
`visibilitychange`, `pageshow` and `focus`. Permission denial, an unavailable signal, a timeout,
an insecure HTTP page and an unsupported browser each produce a specific message. The client does
not enter a game without a real fix and has no synthetic fallback.

## Scene

`Assets/_Project/Scenes/Bootstrap.unity` is generated by `Leodis > Setup > Rebuild Bootstrap Scene`:

- `Main Camera` — orthographic, solid colour `#0B1320`.
- `EventSystem` + `InputSystemUIInputModule` (project uses the Input System package only).
- `App` — `UIDocument` (Bootstrap.uxml + `LeodisPanelSettings`, 1080×1920 scale-with-screen-size)
  and `GameApp`.

Because the scene is produced from code, nothing depends on hand-made Inspector wiring and the
set-up is reproducible on any machine or in the cloud.

## UI

- UI Toolkit was chosen over uGUI because its layout and styling live in text files (UXML/USS)
  that are diffable and can be authored and reviewed without the Inspector.
- Styling uses USS custom properties for colours and USS transitions for screen changes and
  button presses.
- `RadarView` draws the play area with `Painter2D` (vector API). Runners appear at their last
  reveal with a ring that grows and fades until the next reveal, hunters as diamonds, the local
  player with a halo. The same view now draws the real Leeds route, landmarks and play area, so it
  is the readable 2D map; the browser client carries the 3D view.
- Safe-area insets are applied to the `safe-area` element from `Screen.safeArea`.

## Assemblies

- `LeodisOutbreak.Runtime` — ships in builds. No editor code.
- `LeodisOutbreak.Editor` — editor only (scene builder, validation, iOS player settings and
  Xcode build). References Runtime, `Unity.InputSystem`, `UnityEngine.UI` (for `EventSystem`).

## Deliberately not here yet

Push notifications from the Unity client (the server and browser client already implement Web
Push), background location while the screen is locked, AR, and a Cesium or authored 3D map inside
Unity. The server has an implemented Redis shared-store path, but the live deployment is still
single-instance; see [`MULTI-INSTANCE.md`](MULTI-INSTANCE.md). The browser client already has a
real 3D map; see `docs/ROADMAP.md`.
