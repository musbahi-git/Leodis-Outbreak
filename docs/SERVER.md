# Leodis: Outbreak — game server

The authoritative server for online games. It is plain Node.js with one pinned runtime dependency
(`ioredis`) for the optional Redis shared store, so it runs anywhere Node 20 runs and needs no
build step.

The server owns the truth: roles, timers, reveals, captures and boundary eliminations are all
decided here, never on the phone. The Unity client sends its GPS position and its intent
(`tag`) and renders whatever snapshot comes back. The same server also serves a browser play
client at `/play`, so the game can be tried on any phone with a browser before an app build
exists.

## Run it locally

```bash
cd server
npm ci
TEST_REDIS_URL=redis://127.0.0.1:6379 node --test test/   # 226 tests with real Redis
node src/index.js        # listens on http://localhost:8080
```

Then check it is alive:

```bash
curl -s localhost:8080/healthz
```

Open <http://localhost:8080/play> for the browser client.

Point the Unity client at it in one of two ways: edit `GameConfig.DefaultServerUrl`, or set
the `Server Url Override` field on the `App` object in the Bootstrap scene. The phone must be
able to reach the address, so `localhost` only works in the Unity editor on the same machine.

### Testing from a phone on your own Wi-Fi

`localhost` on the phone means the phone, so use the computer's LAN address (for example
`http://192.168.1.24:8080`) and make sure both are on the same network. iOS blocks plain HTTP by
default through App Transport Security, so for a local-only debug build either enable
**Player Settings > Other Settings > Allow downloads over HTTP**, or put the server behind an
HTTPS tunnel. A deployed server is HTTPS and needs neither.

### The browser client

`server/public/` holds a small client that the server itself serves:

| Path | File | Purpose |
| --- | --- | --- |
| `/play` | `public/index.html` | Name entry, lobby, game screen with map, admin panel and event log |
| `/play/manifest.webmanifest` | `public/manifest.webmanifest` | Installable Home Screen app metadata, colours, scope and icons |
| `/play/icons/icon-192.png`, `/play/icons/icon-512.png`, `/play/icons/icon-maskable-512.png`, `/play/icons/apple-touch-icon.png` | `public/icons/` | Home Screen, maskable and Apple touch icons |
| `/play/app.js` | `public/app.js` | DOM, location integration, long-poll loop, map lifecycle, admin controls |
| `/play/location.js` | `public/location.js` | Real GPS first fix, watch recovery and iPhone-safe location diagnostics |
| `/play/core.js` | `public/core.js` | Pure helpers (clock, projection, labels, event log) |
| `/play/leeds.js` | `public/leeds.js` | 17 verified Leeds landmarks, elevations, presets and route order |
| `/play/leeds-map.js` | `public/leeds-map.js` | MapLibre map, 3D buildings, terrain, route, area, pins and compass |
| `/play/leeds-route.js` | `public/leeds-route.js` | Real OSRM road geometry through the landmark route |
| `/play/vendor/maplibre-gl.js` | `public/vendor/maplibre-gl.js` | Vendored MapLibre GL JS 5.24.2 |
| `/play/vendor/maplibre-gl.css` | `public/vendor/maplibre-gl.css` | MapLibre styles and controls |

Those paths are routed from an explicit allow-list, and they are read from disk per request; a
request for anything else under `/play` returns the normal JSON 404. Serving the client from the
same origin as the API means there is no CORS configuration and no second deployment.

The client speaks exactly the same HTTP contract as the Unity client (`POST /v1/sync` with
`waitMs`, bearer player token, snapshot rendering), so a browser session exercises the real
server. Location comes from `navigator.geolocation` only: permission is requested from the first
location action (Check location, Playtest here, Join or Host), and a refusal blocks play with an
explicit message rather than substituting a position. There is no simulation control. A normal
start stays disabled until two players have joined, so a browser hunt is a real two-player game.
The explicit **Playtest here** flow is the one-player exception: it creates a real server session
with `practice: true` at the current position, so GPS and the full sync loop can be tested on one
phone without inventing a second player.

If a sync fails mid-hunt the HUD says `Reconnecting...` and, after three consecutive failures,
`Connection lost. Retrying...`; the next successful sync clears it. Polling continues every two
seconds throughout, so recovery needs no reload.

`public/core.js` duplicates the small equirectangular projection in `src/geo.js` because the
browser cannot import server modules. `test/webclient.test.js` asserts the two produce identical
results, so the copy cannot drift unnoticed.

#### 3D map data

The map is real geography, not an illustration:

| Layer | Source | Licence / credit |
| --- | --- | --- |
| Vector tiles, roads, labels, building footprints and heights | [OpenFreeMap](https://openfreemap.org/) dark style, built from OpenStreetMap | OpenStreetMap ODbL, © OpenStreetMap contributors |
| Terrain and hillshade | [Copernicus DEM terrarium tiles](https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png) via AWS Open Data | Copernicus DEM, accessed through Open-Meteo |
| Landmark coordinates and elevations | OpenStreetMap/Nominatim and [Open-Meteo elevation](https://open-meteo.com/en/docs/elevation-api) | OpenStreetMap ODbL; Copernicus DEM |
| Route | [OSRM](https://router.project-osrm.org/) driving route over OpenStreetMap roads | OpenStreetMap ODbL |
| Map renderer | MapLibre GL JS 5.24.2, vendored in `public/vendor/` | BSD-3-Clause, licence file included |

Building extrusions use the tile's `render_height` and `render_min_height`, with an 8 m fallback
where a height is missing. This is real building massing, not a photorealistic or hand-modelled
mesh. A photorealistic Leeds mesh would need a commercial 3D-tiles service and a billed API key;
that is deliberately not a runtime dependency here.

### Admin panel

The `/play` home screen has an **Admin** button. The passcode is checked on the server and is
never included in the HTML or JavaScript sent to the browser. A successful login returns a
short-lived bearer token (2 hours); only its hash is held in memory. Five failed attempts from
one address in a minute are throttled.

| Route | Auth | Purpose |
| --- | --- | --- |
| `POST /v1/admin/login` | Passcode body `{ "code": "…" }` | Returns `adminToken` and `expiresInSeconds` |
| `GET /v1/admin/sessions` | Admin bearer token | Lists open games, including their join codes |
| `POST /v1/admin/sessions` | Admin bearer token | Creates a game; accepts the same `config` object as `POST /v1/sessions` |
| `POST /v1/admin/sessions/:code/start` | Admin bearer token | Starts a game; may include `config` overrides |
| `POST /v1/admin/sessions/:code/end` | Admin bearer token | Ends a game for everyone |

The panel exposes Leeds area presets (Woodhouse Moor, University of Leeds, Leeds city centre and
the full route), duration, reveal interval, area radius, capture radius, hunter count and a custom
centre. The server clamps every value, so the panel cannot create an unplayable configuration.

## Configuration

All optional, read from the environment at start-up.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8080` | HTTP port. Render and most hosts inject this. |
| `DATA_DIR` | `./data` | Where the checksummed snapshot (`state.json`) and its previous verified generation (`state.json.bak`) are written. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. |
| `TICK_INTERVAL_MS` | `500` | How often session timers, reveals and disconnects are evaluated. |
| `PERSIST_INTERVAL_MS` | `5000` | How often a changed snapshot is flushed to disk. |
| `SESSION_RETENTION_MINUTES` | `120` | How long an ended session stays in memory before it is swept. |
| `ADMIN_CODE` | `LETSGO` | Passcode for the admin panel. Change this for any real event; the default is a development convenience, not a secret. |
| `SESSION_STORE` | `file` | `file` uses the single-process store. `redis` makes every instance use the shared Redis/Valkey store. |
| `REDIS_URL` | empty | Required when `SESSION_STORE=redis`; keep it private. |
| `REDIS_KEY_PREFIX` | `leodis:` | Namespace for every shared key and pub/sub channel. |
| `INSTANCE_ID` | generated | Stable identity for one process, used in logs and heartbeats. Render and Fly IDs are used as fallbacks. |
| `VAPID_PUBLIC_KEY` | generated | Public half of the Web Push key pair, base64url. Served to browsers by `GET /v1/push/key`. Required in shared mode. |
| `VAPID_PRIVATE_KEY` | generated | Private half of the Web Push key pair, base64url. Never sent to a client and never logged. |
| `VAPID_SUBJECT` | the project URL | Contact URI for the push service, either `mailto:` or an `https:` URL. |

### Multi-instance mode

The default `SESSION_STORE=file` mode remains single-instance: sessions, long-poll waiters and
admin tokens live in process memory, and `DATA_DIR` is local to the instance. Do not run more than
one file-backed instance against the same public URL.

`SESSION_STORE=redis` replaces those process-local pieces with the shared Redis/Valkey store,
shared admin authentication and throttling, cross-instance long polls, tick leases and stable VAPID
keys. The server refuses to start in shared mode without `REDIS_URL` and a valid stable VAPID key
pair; it generates an instance identity when one is not supplied. Redis is authoritative: an
outage returns 503 and never falls back to stale local state.

The shared path is implemented and covered. It passed a local two-process test against Redis
7.0.15, including session creation and joins across processes, cross-process long polling and an
admin token issued by one process and used by the other. The live Render deployment is still
single-instance and file-backed. Failure and recovery, hosted smoke and 250-player load gates
remain before raising its instance count; see [`MULTI-INSTANCE.md`](MULTI-INSTANCE.md) and
[`TWO-INSTANCE-TEST-PLAN.md`](TWO-INSTANCE-TEST-PLAN.md).

### Snapshot durability

Every save writes a version 2 envelope: a SHA-256 checksum over the payload plus the payload
itself. The file is flushed with `fsync` and moved into place with an atomic rename, and the
previous verified snapshot is kept as `state.json.bak`. At start-up the server verifies
`state.json` first; a truncated file, a bad checksum or an unsupported version is refused and the
backup is tried instead. Recovery marks the store dirty so the primary is rewritten on the next
save, and a damaged primary is never rotated over the good backup. Pre-checksum version 1
snapshots still load and are upgraded on the next save.

This protects against a crash, a partial write or local corruption. It cannot protect against a
host that discards its filesystem: Render's free plan has no persistent disk, so a redeploy still
ends a game in progress.

Game rules (area, radius, duration, capture radius, reveal interval) are per-session and are
clamped server-side. The defaults are Woodhouse Moor: centre `53.81083, -1.56111`, radius
280 m, 30-minute games, a reveal every 120 s, 12 m capture radius.

When the VAPID keys are not set, the server generates one pair per process. That is fine for
local play, but every restart invalidates existing subscriptions, so set both variables on a
real deployment.

## API

Every response is JSON. Errors always look like this, with a matching HTTP status:

```json
{ "ok": false, "error": { "code": "invalid_code", "message": "Session codes are six characters." } }
```

Tokens are returned exactly once, at creation or join, and are sent as
`Authorization: Bearer <token>`. The server only stores SHA-256 hashes of them.

### `GET /healthz`

Process liveness and a session count. Also available as `GET /health`. It stays `200` when the
shared store cannot be read so a Redis outage does not make the platform restart every instance:
`sessions` becomes `null` and `readiness` becomes `"unavailable"`, while game routes return `503`.

```json
{ "ok": true, "service": "leodis-outbreak-server", "version": "1.0.0", "uptimeSeconds": 42, "sessions": 1, "readiness": "ok", "now": "2027-01-01T12:00:00.000Z" }
```

### `GET /`

A small HTML status page with aggregate counts per phase. Useful to check a deployment in a
browser without any tooling. It deliberately shows no session codes: a code is all anyone needs
to join a private game, and the page is reachable by anyone with the URL.

### `POST /v1/sessions` — create a session (the host)

Body may be empty, or supply rule overrides:

```json
{ "config": { "durationSeconds": 1800, "revealIntervalSeconds": 120, "captureRadiusMetres": 12 } }
```

Response `201`:

```json
{
  "ok": true,
  "code": "GBEBFX",
  "organiserToken": "…",
  "config": { "…applied, clamped rules…" },
  "area": { "centerLat": 53.81083, "centerLon": -1.56111, "radiusMetres": 280 },
  "maxPlayers": 300
}
```

Keep `organiserToken` on the hosting device. It is the only way to start or end the session.

### `GET /v1/sessions/:code`

Public lobby summary: `phase`, `playerCount`, `maxPlayers`, `area`, `config`. Use it to show
"3 players waiting" before joining.

### `POST /v1/sessions/:code/join`

```json
{ "name": "Ahmad" }
```

Response `201` with `playerId`, `playerToken`, `name` and `phase`. Joining is only allowed in
the lobby phase. Names are trimmed and length-checked.

### `POST /v1/sessions/:code/start`

Organiser bearer token required. Body may include `{ "practice": true }`, which starts a solo
game with no hunters. The browser client's **Playtest here** button uses this path after a real
location fix, so the same flow works without a second player.

### `POST /v1/sessions/:code/rematch`

Player bearer token required. A finished hunt can be replayed in the same session: the server
keeps the players, settings and join code, clears all capture, reveal and position state, then
starts a fresh hunt. Every player may ask once the previous hunt has ended; asking while a hunt
is still running returns `409 not_ended`. The long-poll is released immediately, so every phone
moves to the new hunt without rejoining.

### `POST /v1/sessions/:code/end`

Organiser bearer token required. Ends the session for everyone and publishes the outcome.

### `POST /v1/sessions/:code/announce`

Organiser bearer token required. Body `{ "message": "…" }`, published to all players as an
event, for a "we start in two minutes" style message.

### `GET /v1/push/key`

The VAPID public key a browser needs before it can subscribe. Public by design.

```json
{ "ok": true, "enabled": true, "publicKey": "B...", "subject": "https://github.com/musbahi-git/Leodis-Outbreak" }
```

`enabled` is `false` and `publicKey` empty only when push has been switched off.

### `POST /v1/push/subscribe` and `POST /v1/push/unsubscribe`

Player bearer token required. Body `{ "code": "ABC123", "subscription": { ... } }`, where
`subscription` is the browser's `PushSubscription.toJSON()`. A malformed subscription returns
`400 invalid_subscription`; a server without VAPID keys returns `503 push_unavailable`.
Subscriptions live in memory, so after a server restart each browser must subscribe again.
Delivery is best effort, and a `404` or `410` from the push service forgets that subscription.

### `POST /v1/sync` — the main game loop call

Player bearer token required. The client calls this roughly once a second while the app is open.

```json
{
  "code": "GBEBFX",
  "lastSeq": 41,
  "waitMs": 900,
  "position": { "lat": 53.8109, "lon": -1.5612, "accuracy": 8 },
  "action": { "type": "tag", "targetId": "p_abc123" }
}
```

All fields except `code` are optional. `waitMs` turns the call into a long poll: if nothing has
changed since `lastSeq`, the server holds the request open (up to 25 s) until something does.
That is what makes the lobby and the HUD update instantly without hammering the server.

One more optional field drives phone-to-phone ranging: `"ranging": { "peerId": "p_…", "token": "…" }`.
A client offers its own Nearby Interaction discovery token for a peer; the server holds that offer for
30 s and, when the peer offers one back, puts each phone's token in the other's next response. Tokens
are only relayed: no distance is measured or stored on the server. An offer is refused unless the hunt
is running, both players are still active, both positions are fresh, and the pair is within 20 m of
each other. That radius stays inside the distance where two players could already see each other,
because a relayed token tells each phone that the other is nearby.

A paired phone reports what it measured with `"range": { "peerId": "p_…", "distanceMetres": 3.2 }`.
A capture then needs a recent report from both phones: the server uses the larger of the two
distances, ignores a pair that disagrees by more than 5 m, and falls back to comparing GPS positions
when it has no usable pair. One phone's report alone never decides anything.

Response:

```json
{
  "ok": true,
  "unchanged": false,
  "positionStatus": { "…accepted or rejected, with a reason…" },
  "actionStatus": { "…result of the tag…" },
  "ranging": { "status": {…}, "measurement": {…}, "deliveries": […], "pending": […] },
  "snapshot": { "…the full authoritative view for this player…" }
}
```

`positionStatus` and `actionStatus` are `null` when the request did not include them; the Unity
client ignores both and reads the snapshot.

`ranging.status` is the result of the offer carried by this request, and `ranging.measurement` is the
result of a reported distance. Both are `null` when the request carried neither. `deliveries` holds peer tokens waiting for this player and `pending` lists players waiting on
one from this player; both are empty when nothing is in flight. A relayed token stays available until
it expires, so a dropped response does not cost the pairing.

### Snapshot shape

```json
{
  "seq": 42,
  "serverTime": "2027-01-01T12:00:00.000Z",
  "code": "GBEBFX",
  "phase": "running",
  "outcome": "undecided",
  "elapsedSeconds": 312,
  "remainingSeconds": 1488,
  "secondsUntilNextReveal": 48,
  "revealsPublished": 2,
  "area": { "centerLat": 53.81083, "centerLon": -1.56111, "radiusMetres": 280 },
  "config": { "…" },
  "you": { "id": "p_abc123", "name": "Ahmad", "role": "runner", "state": "active", "connected": true, "capturesMade": 0 },
  "players": [
    {
      "id": "p_abc123",
      "name": "Ahmad",
      "role": "runner",
      "state": "active",
      "you": true,
      "connected": true,
      "hasPosition": true,
      "position": { "lat": 53.8109, "lon": -1.5612 },
      "positionIsLive": true,
      "positionAgeSeconds": 0.4,
      "positionPublishedAt": 312.1,
      "accuracyMetres": 8
    }
  ],
  "events": [ { "seq": 42, "type": "reveal", "message": "Reveal 2 published.", "at": 300 } ]
}
```

Two things about this payload are deliberate and load-bearing for Unity:

- **No nulls.** `hasPosition` says whether `position` means anything, and `positionIsLive` says
  whether it is current. `JsonUtility` cannot deserialise `null` into a numeric field, and a
  null object becomes a default instance, so every number is always present.
- **Numbers only where they fit.** Coordinates are 6 decimal places (about 10 cm), which is far
  more precision than GPS gives, and fit comfortably in a `float` on the client.

## Who can see what

This is enforced in `snapshotFor` on the server, not in the client:

- Your own position is always live and exact.
- Hunters' positions are public to everyone in the session.
- Another runner's position is only sent after a reveal, and then it stays at the revealed
  point until the next reveal — moving does not update what hunters see.
- Eliminated and disconnected players are reported without a position.

## Proximity alerts

While a session is running, the server measures every hunted runner against the nearest fresh
hunter. Inside 60 m it raises a warning at most once every 30 s, naming the hunter and the
rounded distance. The warning appears in that player's snapshot as `alert`, and the same event
is sent as a Web Push notification to every subscription the player registered. Clients never
decide proximity, and the hunter is never told where the runner is.

## Deploying

The server is live at <https://leodis-outbreak.onrender.com> on Render's free plan. The
`render.yaml` blueprint and `server/Dockerfile` can reproduce the deployment:

1. Push this repo to GitHub (already done).
2. In Render: **New > Blueprint**, pick the repo, apply. It reads `render.yaml`, builds
   `server/Dockerfile` and health-checks `/healthz`.
3. The live URL is already set in `GameConfig.DefaultServerUrl` in
   `Assets/_Project/Scripts/Runtime/Net/GameConfig.cs`, so every build points at it.

The free plan provides 512 MB RAM and 750 instance-hours per month, but the service sleeps after
15 idle minutes. Open `/play` or `/healthz` before a play test to wake it. For a real event,
either pay for an always-on instance or accept a cold-start delay on the first request.

Any other container host works the same way:

```bash
cd server
docker build -t leodis-server .
docker run -p 8080:8080 -e DATA_DIR=/data -v leodis-data:/data leodis-server
```

### What free hosting actually gives you

- The free instance sleeps after a period of inactivity, so the first request after a quiet
  spell takes tens of seconds. Open the URL in a browser before a play test to wake it.
- Free instances have no persistent disk. Sessions live in memory, so a restart or redeploy
  ends any game in progress. The checksummed snapshot can recover a process crash while the
  container filesystem survives, but it cannot survive the free plan discarding that filesystem.
- One instance only on the free deployment. Its sessions are in memory and there is no
  cross-instance coordination, so do not scale it without provisioning a shared store and passing
  the outstanding multi-instance gates.

## Tests and continuous integration

```bash
cd server
npm ci
TEST_REDIS_URL=redis://127.0.0.1:6379 node --test test/
```

226 tests pass against a real Redis 7.0.15 server, with 100% line coverage across the server and
browser client. The shared-store files skip when `TEST_REDIS_URL` is unreachable, so a green run
without Redis is not evidence that they passed.

| File | Covers |
| --- | --- |
| `test/geo.test.js` | Distance, projection and coordinate rounding |
| `test/session.test.js` | Roles, timers, reveals, captures, boundaries, persistence, proximity alerts, the null-free snapshot |
| `test/store.test.js` | Checksummed snapshots, backup rotation, corruption fallback, legacy upgrade, failed-save retry and no-op saves |
| `test/api.test.js` | Every route, bearer auth, error envelopes, the status page not leaking codes |
| `test/admin.test.js` | Passcode checking, token expiry, request throttling, admin game creation and settings |
| `test/webclient.test.js` | Client helpers, projection parity with `src/geo.js`, static file serving, the installable app manifest and icon bytes, real map data, the solo playtest request and the exact request sequence the browser makes |
| `test/webpush.test.js` | VAPID signing, aes128gcm encryption, subscription validation and push-service failure handling |
| `test/pushhttp.test.js` | The push HTTP routes and a full encrypted delivery decrypted exactly as a browser would |
| `test/location.test.js` | First-fix ordering, permission refusal, watch timeout recovery, resume refresh, cleanup and the browser timer regression |
| `test/redis.test.js` | The real-Redis contract: checksums, locking, compare-and-set retries, cross-instance long polls, leases, corruption and a two-instance HTTP flow |
| `test/multi-process.test.js` | Two real `node src/index.js` processes sharing one Redis: heartbeats, create/join/start across processes, a cross-process long poll and a shared admin token |
| `test/repository.test.js` | The async repository seam over the original in-memory store |
| `test/config.test.js`, `test/tokens.test.js`, `test/pushkeys.test.js` | Environment parsing, token validation and fail-closed VAPID handling |
| `test/http.test.js`, `test/leeds-map.test.js` | HTTP boundary failures and the browser MapLibre lifecycle |

`.github/workflows/server-tests.yml` installs the pinned dependencies, starts a real Redis 7.0.15
service, runs the suite on Node 20 and 22 for every push and pull request that touches `server/`,
then boots the real server, waits for `/healthz` and fetches `/play` and `/play/app.js`, so a
missing static file or a start-up crash fails the build. The updated workflow has not been run on
GitHub yet.

## Load behaviour

`tools/loadtest.js` generates load-test players that join, start and then sync at 1 Hz with a
wandering position. Leave the URL out to spin up a local server, or pass a deployed base URL:

```bash
node tools/loadtest.js 250 20     # local: 250 players for 20 seconds
node tools/loadtest.js 100 15 https://leodis-outbreak.onrender.com
```

On the development machine, 250 players produced about 250 sync requests per second with zero
errors, p50 6.9 ms, p95 38.4 ms and p99 100 ms. A later run at 300 players for 20 seconds held
300 sync requests per second with zero errors, p50 3.4 ms, p95 25.7 ms, p99 64.0 ms, a maximum of
146 ms and about 50 MB of heap growth. Treat these numbers as a local baseline, not a production
guarantee.

On 1 January 2027, the same tool ran against the deployed Render free instance:

| Players | Duration | Sync rate | Errors | p50 | p95 | p99 |
| --- | --- | --- | --- | --- | --- | --- |
| 25 | 10 s | 25.0/s | 0 | 543 ms | 1,043 ms | 1,132 ms |
| 100 | 15 s | 100.0/s | 0 | 160 ms | 505 ms | 651 ms |
| 250 | 20 s | 121.9/s | 0 | 2,340 ms | 2,846 ms | 2,935 ms |

The free instance handled 100 players at 1 Hz with sub-second p95 and no errors. At 250 players it
fell to about 122 syncs per second and multi-second latency, so it did not meet the 250-player
target at 1 Hz. A 250-player event needs a larger instance, or a shared session store with more
than one instance, not the free plan. These are measurements of the current deployment, not a
capacity promise.
