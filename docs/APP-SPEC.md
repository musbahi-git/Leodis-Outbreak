# App specification — what the phone app must be

This is the design of record for the Unity client. It exists because a native iOS
build costs scarce macOS CI minutes and a seven-day signing window, so the app has
to be designed and finished before it is built rather than discovered on a device.

Status marks are honest: **Built** means in the repository, **Designed** means
agreed here but not yet written, **Later** means deliberately deferred.

## Principles

1. **The server owns the game.** The client sends position and intent and renders
   what comes back. It never decides a role, a capture, a reveal or an elimination.
   Any rule the client computes for itself is a bug waiting to disagree with the server.
2. **Real GPS only.** `Input.location` on device, `navigator.geolocation` in the
   browser. A refused permission stops play with a clear explanation. Nothing
   substitutes a synthetic position, ever.
3. **Leeds only.** Coordinates, place names and the play area may be hardcoded.
   There is no reason to build a general-purpose location game.
4. **Offline demo is a real feature**, not a stub: it is what makes the app
   demonstrable when there is no signal, no session and no other players.
5. **Readable outdoors, one-handed.** Large type, high contrast, thumb-reachable
   primary actions, no critical information that depends on colour alone.

## Screen map

```
Home ──┬── How to play ── back
       ├── Settings ── back
       ├── Location help ── back
       ├── Join a game ──┐
       ├── Host a game ──┴── Lobby ── HUD ── Results ── Home
       └── Offline demo ───────────── HUD ── Results ── Home
```

Location help opens from the home alert or the HUD GPS row and returns to whichever
screen was underneath. Screens never stack more than one level deep except
Home → How to play → back.
The HUD is the only screen that can be left without a navigation decision, and
leaving it always goes through Results or an explicit confirmation.

## 1. Identity and profile

| Item | Behaviour | Status |
|--|--|--|
| Display name | Required to join or host. Trimmed, 1–24 characters. Persisted so a returning player never retypes it. | Built |
| Last session code | Prefilled on Home after a successful join or host, so a rejoin is two taps. | Built |
| Profile storage | `PlayerPrefs` behind an interface, so the storage is swappable and testable without Unity's device layer. | Built |
| No accounts | There is no login, no email, no password. The name is a label on a session, nothing more. | Built |
| Multiple players on one phone | Not supported. One install is one player. | Built |

## 2. Home

Elements: eyebrow, title, one-line premise, status card, online card (name, code,
join, host), primary Start button, footer.

| State | What the player sees | Status |
|--|--|--|
| Idle | Status `Ready`, Start enabled, join/host available. | Built |
| Name missing | Inline message `Enter your name first.` No navigation. | Built |
| Code malformed | Inline message `Session codes are six characters.` | Built |
| Joining | `Joining ABC123...`, buttons disabled, spinner affordance. | Built |
| Hosting | `Creating a session...`, then the host panel with a shareable code. | Built |
| Joined, in lobby | Status `Online`, Start disabled, live player count. | Built |
| Server unreachable | Specific message plus a Retry action. Never a silent failure. | Built |
| Returning player | Name prefilled, last code prefilled, status `Welcome back`. | Built |

Copy rules: the status line is a sentence fragment without a full stop when it is a
state (`Ready`), and a full sentence with a stop when it is an instruction
(`Enter your name first.`).

## 3. How to play

A single scrollable screen, no more than five short blocks:

1. **The game in one line** — runners hide, hunters hunt, captured runners join the hunt.
2. **If you are a runner** — stay inside the circle, keep moving, expect a reveal every N seconds.
3. **If you are a hunter** — you see runners only at each reveal, and the marker is where they were, not where they are.
4. **Getting caught** — a hunter within the capture radius converts you. You keep playing as a hunter.
5. **Signal and battery** — the app needs location permission and a clear view of the sky; it will warn rather than guess.

Status: **Built**. Home also carries a How to play button, and the sheet can be dismissed with Back.

## 4. Lobby

| Feature | Behaviour | Status |
|--|--|--|
| Player list | Names with role once assigned; the local player marked. | Built |
| Share code | Large code plus a Copy button that puts it on the clipboard. | Built |
| Organiser controls | Start session, visible only to the organiser. | Built |
| Non-organiser message | `Waiting for the organiser to start.` | Built |
| Left the lobby | Explicit Leave action returning Home without killing the session for others. | Built |

## 5. HUD

| Element | Behaviour | Status |
|--|--|--|
| Phase label | `HUNT IN PROGRESS` / `SESSION OVER`. | Built |
| Role line | `You are a Runner` / `You are a Hunter`. | Built |
| Role brief | One line of what to do right now, changing with role and capture state. | Built |
| Location status | One honest line about the current fix: its accuracy, its age, or the reason there is none. | Built |
| Timer | Counts down, turns urgent under 30 s, flashes red under 10 s. | Built |
| Map | Play area, landmarks, route, other players' last known positions, own position. | Built |
| Compass | North-up dial hanging over the map's top-right corner, pointing at the nearest hunter (or, for a hunter, the nearest revealed runner), with the distance and the age of the sighting. | Built |
| Stats | Runners free, hunters, seconds to next reveal. | Built |
| Roster | Compact list of players and roles, scrollable, local player pinned first. | Built |
| Event log | Newest first, latest line emphasised. | Built |
| Connection state | `LIVE`, `RECONNECTING`, `OFFLINE` beside the clock, derived from failed syncs, and hidden in the offline demo. | Built |
| End session | Confirmation naming the consequence for everyone in the session. | Built |
| Reveal cue | Haptic buzz and a brief highlight on the reveal stat when a reveal lands. | Built |
| Capture cue | Full-width `YOU HAVE BEEN CAUGHT` banner explaining the new role, with a Got it button and a seven-second self-dismiss. | Built |

## 6. Map

The Unity client now draws a real 2D vector map of Leeds. The verified 20.7 km route and
all 17 landmarks come from the browser client's OpenStreetMap and OSRM data; the route is
baked in at a 2 m simplification tolerance, and each landmark keeps its Copernicus DEM
elevation. The map draws that route, the named landmarks, the real play-area circle and
every player at their reported position relative to the snapshot's real area centre.
Landmark names avoid each other with a deterministic layout, and the map carries its
OpenStreetMap attribution. There are no tiles, no map network requests and no new package.

Runner and hunter marks and the stale-reveal rings are unchanged; only their placement is
now geographic. The map has not yet been seen running on a phone. Its projection, frame
containment, area placement, scale and label layout are covered by logic checks, and the
real UXML tree with its landmark labels is covered by a play-mode check.

Over the top-right corner of the map sits a north-up compass that hangs past the frame
rather than sitting inside it. It points at the nearest hunter (or, for a hunter, the
nearest revealed runner), states the distance in metres, and says how old the sighting
is once it passes five seconds. When the player's own position or any opponent position
is missing it reads `NO FIX` or `NO TARGET` rather than inventing a bearing. Its bearings
are covered by the logic checks; it has not yet been seen running on a device.

The next steps, in order of value per unit of risk:

1. **Real geography, drawn cheaply** — Built as a 2D vector map with no tiles or network
   dependency. The route, landmarks, play area and live marks all use real coordinates.
2. **Pan and zoom** with momentum and a recentre button.
3. **3D city** — Cesium or authored geometry, only after 1 and 2 prove readable on a
   phone. This is where a build is most likely to disappoint, so it goes last.

Status: 1 is **Built**, 2 and 3 are **Later**.

## 7. Results

| Item | Behaviour | Status |
|--|--|--|
| Headline | `Runners survive` / `Hunters win` / `Session ended`. | Built |
| Summary | Time played, captured count, still free, reveals published. | Built |
| Roster | Every player with what happened to them, local player pinned first. | Built |
| Personal line | What happened to you specifically: survived, caught at 04:12, never caught. | Built |
| Play again | Same players and settings, a fresh hunt in one tap. | Built |
| Share result | Plain-text summary suitable for a group chat. | Built |

## 8. Offline demo

| Feature | Behaviour | Status |
|--|--|--|
| Synthetic match | Runners and hunters simulated on device, reveals and captures included. | Built |
| No location needed | The demo never asks for permission. | Built |
| Clearly labelled | The HUD marks the session as a demo so it is never mistaken for a live game. | Built |
| Deterministic | Seeded, so a bug can be reproduced exactly. | Built |

## 9. Settings

| Setting | Default | Why | Status |
|--|--|--|--|
| Display name | empty | Persisted identity. | Built |
| Haptics | on | Confirmation without looking at the screen. | Built |
| Reduce motion | off | Fewer transitions for comfort and battery. | Built |
| High contrast | off | Outdoor readability. | Built |
| Server URL | build default | Field-testing against a local server without a rebuild. | Built |
| Reset profile | — | Clears stored name and code, with confirmation. | Built |

## 10. Errors, permissions and lifecycle

| Situation | Required behaviour | Status |
|--|--|--|
| Location permission denied | Explain, offer Settings deep link guidance, keep the demo playable. | Built |
| Location services off | Distinct message from permission denied. | Built |
| No GPS fix within 30 s | Explain sky view and retry; never start a live session on a guess. | Built |
| Poor accuracy (> 75 m) | Reject the fix and say so. | Built |
| Glitch jump | A reading that would need impossible travel is dropped; three in a row resync. | Built |
| Fix goes stale | Past 20 s the position is no longer presented as current. | Built |
| Approximate location only | Explain that Precise Location must be on for Leodis. | Built |
| Request timeout | Bounded retries with increasing delay, then a clear failure state. | Built |
| Session expired (401) | Stop polling, explain, return Home. | Built |
| App backgrounded | Pause polling, resume on foreground, resync immediately, never double-count events. | Built |
| Phone screen would sleep during a hunt | The live HUD holds the display awake; menus return to the device sleep setting. | Built, policy covered by editor checks |
| Network lost mid-game | `RECONNECTING` and then `OFFLINE` beside the clock, recovery on the next successful sync, no data invented. | Built |
| Server asleep (free tier) | First request may take ~30 s; show waking-up copy rather than a timeout. | Built |

Every request has a 60-second ceiling. A sync is retried at most three times, waiting
1 s and then 2 s, and only for no response, 408, 502, 503 or 504; after that the HUD
says the server did not answer rather than leaving the player guessing. Join, host,
start, end and rematch are deliberately single-attempt: repeating a join would put the
same player in the lobby twice, which is worse than a clear failure the player can retry
by hand. A join that takes longer than three seconds shows waking-server copy, because
the free instance sleeps when idle and a cold start is normal rather than a fault.

Backgrounding a phone stops both polling and location, so a pocketed device is not
holding the GPS awake. Coming back starts a sync that carries the last sequence number
the client saw, and the client merges events by that number too: a repeated delivery
updates a line instead of adding a second, and the HUD keeps the six most recent.

## 11. Polish checklist

- Type scale limited to the six sizes already in the stylesheet; no new sizes without a reason.
- Every destructive action confirms; every destructive confirmation names the consequence.
- Every list has an empty state with a sentence, not a blank box.
- Every network action has three visible states: working, succeeded, failed with a next step.
- Motion is short (120–320 ms), eased, and suppressed when Reduce motion is on.
- Tap targets at least 88 px at the 1080-wide reference resolution.
- No text below 20 px at reference resolution; critical readouts at 40 px or more.
- Colour is never the only signal: role, capture and urgency all carry text too.
- Copy is British English, sentence case, no exclamation marks, no jokes at the player's expense.

## 12. Deliberately not in the first device build

Push notifications from the Unity app, background location with the screen locked, AR mode,
accounts, in-app purchases, a server-authoritative map of other people's live positions
(impossible by design), Android-specific polish, and any 3D city rendering. The browser client
does support proximity alerts and Web Push; see `docs/SERVER.md`.

## 13. Build order

1. Verify everything marked Built on a real device, starting with the browser client
   and then the Unity app once it is signed.
2. Fix what device testing exposes, without adding new scope.
3. Field test with a small group in a bounded Leeds area.
4. Pan and zoom on the map.
5. Only then: 3D city rendering.

Every table above is Built; no Designed items remain. Pan/zoom and 3D are deliberately
Later because they need device evidence first. Identity persistence, How to play, the
role brief, the results roster, the connection indicator, the capture banner, the
end-session confirmation, the reveal highlight, the demo label, the personal result
line, the share summary and the real Leeds vector map are done.

Each step is a code change plus local Unity compilation and validation, not a CI
build. A macOS build happens when a step is worth putting in someone's hand.

## 14. Location precision

Everything the game decides is decided on a position, so the position pipeline is
held to a higher standard than the rest of the client. The rule: a coordinate that
reaches the server must be a real measurement, unaltered, and checked before it was
trusted.

The path is `Input.location` → `LocationProvider` → `PositionFilter` →
`RemoteBackend` → server.

`PositionFilter` accepts a reading only when it passes every one of these, in order:

| Check | Rejects | Why |
|--|--|--|
| Timestamp present | `NoTimestamp` | A reading with no time cannot be aged or compared. |
| Coordinate in range | `InvalidCoordinate` | NaN or out-of-range values poison every later calculation. |
| Not null island | `NullIsland` | Devices report 0,0 before the first real fix; accepting it puts the player in the Atlantic. |
| Accuracy stated | `AccuracyMissing` | Without an accuracy there is no way to know whether the reading is usable. |
| Not approximate | `ApproximateLocation` | Above 500 m means Precise Location is off, which is a setting to fix, not noise to filter. |
| Usable accuracy | `Inaccurate` | Above 75 m the reading cannot place a player inside a 12 m capture radius. |
| New information | `Duplicate` | The platform repeats its last reading, and a repeat must not disturb plausibility state. |
| Plausible travel | `ImplausibleSpeed` | A jump needing more than 12 m/s, twice the reported accuracy, plus 15 m is a glitch. |

Three consecutive implausible readings are accepted rather than rejected. A genuine
re-fix after a tunnel or a lift must not leave the client permanently out of step
with where the player actually is.

No smoothing. Every coordinate handed to the server is a measurement the device
reported, never an average, an interpolation or a guess. Averaging would make the
number look better while making it less true, and it would smooth away exactly the
kind of glitch this filter exists to catch.

Freshness. A reading older than 20 s is not presented as the player's position.
`LocationProvider` asks for 1 m accuracy and no distance filter, so a stationary
player still produces readings and staleness stays detectable; a distance filter
would silence the very updates that prove the GPS is alive.

The HUD says which of these is happening, in one line, coloured by severity:
`GPS ±4 m · excellent`, `GPS ±22 m · fair`, `GPS ±48 m · poor, move to open sky`,
`GPS signal lost. Last fix 34 s ago.`, `Approximate location only. Turn on Precise
Location for Leodis in Settings.`, `Waiting for a GPS fix.` The line is absent in
the offline demo, where there is no real position to report.

When the player can change something — permission denied, services off, approximate
location, or no fix after 30 s — the same line also appears as a home alert and a help
action appears beside the HUD readout. Location help gives the step-by-step fix, a
Settings button that opens the app's own settings page on iOS and Android, and a retry
that genuinely restarts `Input.location`. A healthy fix leaves all of it hidden.

Every case above is asserted in the headless logic check — null island, missing
accuracy, 500 m and 90 m rejections, a 6 m acceptance, duplicate handling, a real
10 m walk, a 500 m glitch with the three-rejection resync, staleness, the quality
bands and every presentation string — so the rules are tested without a phone or a
build.

One gap is deliberate. The server's capture check (`_checkCaptures` in
`server/src/session.js`) measures raw distance against a 12 m radius with no
accuracy tolerance, while its position-update check *is* accuracy-aware. A single
poor-but-accepted fix could therefore capture someone who was not inside the radius.
The client filter above makes that much less likely by refusing anything worse than
75 m, but the fair fix is server-side: widen the capture or tag radius by the
reported accuracy, capped at a sane maximum. That changes game rules, so it is
recorded here as a recommendation rather than slipped in.

Status: filter, freshness, HUD line and the checks over them are **Built**. Real
world accuracy, outdoors, on a phone is **Later** — it cannot be claimed until the
app has run on a device.

### What accuracy a phone can actually reach

This is recorded because it is the one part of the pipeline that code cannot
improve, and it is better to write the ceiling down than to promise past it.

An iPhone's own GNSS is a few-metre instrument. GPS.gov puts consumer phones at
about 4.9 m under open sky. A controlled open-sky trial of phone receivers found
median horizontal errors of 0.9–3.4 m, and an urban study of an iPhone measured
7–13 m depending on conditions. Individually, a single fix can come in under a
metre — one forest trial recorded a best case of 0.06 m — but that is luck, not a
repeatable figure, and nothing in an app can make it repeatable.

The reason is structural: iOS does not expose raw GNSS measurements. There are no
pseudoranges and no carrier phase to correct, so no app on iPhone can run RTK or
PPP processing on the built-in receiver, however clever it is. Apple's own
developer support states plainly that Core Location builds a mix of signals and
does not provide raw data.

The suggested lever of `kCLLocationAccuracyBestForNavigation` is not the answer
either. Apple describes it as the highest accuracy plus extra sensor data, intended
for navigation apps and for use while the device is plugged in, and it requires
precise-location authorisation. A published comparison of the iOS accuracy
settings found no significant difference between it and `Best`. This client
therefore asks for the best ordinary accuracy and does not pretend to more.

Two routes reach a metre or better, and neither is a code change to this app:

1. **An external Bluetooth GNSS receiver with RTK corrections.** Once such a
   receiver is paired, iOS uses it in place of the internal sensor for Core
   Location, so the app benefits with no modification. Buying guides put RTK
   receivers from roughly £80 upward, with free correction streams available.
   This is the only route to reliable sub-metre positioning on an iPhone.
2. **Ultra-wideband peer ranging for the capture moment.** Two iPhones with UWB
   can measure the distance between themselves directly, which is precisely the
   question a capture asks and is far more accurate than comparing two GNSS
   fixes. This needs no hardware purchase, because the radio is already in the
   phone. See the section below.

What this codebase contributes to the error budget, for the record: the server
stores full-precision coordinates and compares them at full precision, the wire
format rounds to six decimal places (about 11 cm), distances use a haversine on
the same earth radius on both sides, and nothing is smoothed or interpolated. The
software adds no measurable error to whatever the receiver reports.

Status: ceiling documented. Sub-metre positioning on a bare iPhone is **not
achievable**; external receiver support needs no code; UWB ranging has its server
side built, with the device side still to come.

Sources: [GPS.gov](https://www.gps.gov/gps-accuracy),
[open-sky receiver trial](https://bpspubs.onlinelibrary.wiley.com/doi/full/10.1002/2688-8319.70015),
[urban iPhone study](https://pmc.ncbi.nlm.nih.gov/articles/PMC6638960/),
[Apple on raw GNSS](https://developer.apple.com/forums/thread/693229),
[kCLLocationAccuracyBestForNavigation](https://developer.apple.com/documentation/corelocation/kcllocationaccuracybestfornavigation),
[iOS accuracy setting comparison](https://www.flybuy.com/understanding-location-settings-for-your-ios-and-android-apps),
[paired receiver behaviour](https://www.junipersys.com/support/article/14709),
[RTK receiver guide](https://boundaryfinder.co.uk/gps-accuracy).

### Proximity ranging without buying anything

The earlier suggestion of an external RTK receiver was the wrong answer for this
game. At 300 players and roughly £80 a receiver it is about £24,000 of hardware
before anyone has played, for a game about walking around Leeds. It stays
documented because it is the only route to sub-metre positioning, but it is not a
route this game should take.

The right answer is already in the players' pockets. Every iPhone from the 11
onward contains an ultra-wideband radio, with the exceptions of the second- and
third-generation iPhone SE, the 16e and the 17e. Two of those phones can measure
the distance between themselves directly, using Apple's Nearby Interaction
framework, with no accessory and no account. That is not a positioning system: it
does not tell a phone where it is on Earth. It answers a narrower and much more
useful question — how far apart are these two phones — which is exactly what a
capture asks, and it answers it far better than subtracting two GNSS fixes that
are each a few metres uncertain.

So location is layered, and the layers have different jobs:

1. **GPS keeps the map.** Position on the map, the reveal, the play area, the
   distance readouts and everything the server decides about where a player is all
   stay on Core Location. Nothing about UWB changes a player's coordinates.
2. **UWB answers the capture question.** When a hunter is close enough to a runner
   to try, the two phones range each other and the measured separation decides
   whether the capture lands. A GPS-based capture at 12 m is a guess with a
   several-metre error bar; a ranged capture at 3 m is a measurement.

The server's part is a switchboard and a referee. `POST /v1/sync` accepts an
optional `ranging` object carrying this phone's discovery token and the peer it
wants to range. Tokens are meaningless without the matching phone, are held for
30 s, and are handed over only when both sides have offered. The server refuses an
offer unless the hunt is running, both players are active, both positions are
fresh, and the pair is within 20 m of each other. That radius is deliberately
small: a relayed token tells each phone that the other is nearby, which is
information this game otherwise hides, so being paired has to stay inside the
distance where the two players could already see each other. Twenty metres still
leaves room for the session to establish before a capture at 12 m. Offers and
tokens expire, at most four deliveries are held per player, and tokens are capped
at 512 characters.

A paired phone also reports what it measured, through an optional `range` object
carrying the peer and the distance in metres. A capture then needs both phones to
have reported recently and to agree: the server uses the larger of the two
distances, so a capture only lands when both phones say they are close. One
phone's word alone changes nothing, a stale report changes nothing, and a pair of
reports that disagree by more than 5 m is ignored as untrustworthy. When there is
no usable measured pair the server falls back to comparing GPS positions exactly
as it did before. That is the whole trust model: a single client cannot force a
capture, and colluding clients can only cheat themselves.

Using it on a device has constraints worth writing down before anyone builds the
plugin:

- The session works in the foreground only. A backgrounded session suspends, and
  running one in the background needs the `com.apple.developer.nearby-interaction`
  entitlement; foreground use needs no entitlement at all, only the
  `NSNearbyInteractionUsageDescription` string. The iOS build step writes it into
  the generated Info.plist and links `NearbyInteraction.framework`, so whoever
  builds on a Mac needs no hand-editing of the Xcode project.
- Apple's guidance puts the best results within about 9 m, with both phones
  portrait, facing each other, back camera uppermost. That suits a capture, which
  happens at conversational distance, and not a city-wide fix.
- Accuracy is excellent when conditions are good and inconsistent when they are
  not: published measurement work puts UWB error under 20 cm while also finding it
  unreliable in some real environments. The game must therefore treat a failed
  range as a failed range, not as a large distance.
- Extended range on iPhone 15 and later widens the usable distance, but this game
  does not depend on it.
- Nothing here is cross-platform in the same way: Android UWB exists but is far
  less uniform, so a mixed-device hunt falls back to GPS for captures.

Status: the server side is built and covered by tests — sixteen session-level
cases and one full HTTP round trip, covering the relay gate, pairing, expiry,
measured captures, disagreement and staleness. The client side now exists in three
pieces: `RangingPolicy` decides which nearby player is worth measuring and whether
a measurement is current (13 assertions in the headless logic check); the C# bridge
forwards to the iOS plugin and compiles as part of the Unity project; and
`Assets/Plugins/iOS/LeodisRanging.mm` is the Nearby Interaction plugin itself.

The plugin has **never been compiled**, because this machine has no Xcode. It is
written against Apple's documented API and reviewed, but the first macOS build is
what will actually test it — expect to fix something there. The build step that
writes the usage description and links the framework is the same: it compiles, but
it has never run, because running it needs Xcode. Until a device build runs and two
phones measure each other, no claim is made that any of this ranges
anything. The Unity side degrades honestly: where the radio is unavailable it
reports no support, sends no offers and never fabricates a distance.

Sources: [Apple UWB device list](https://support.apple.com/en-gb/109512),
[Nearby Interaction sessions](https://developer.apple.com/documentation/nearbyinteraction/initiating-and-maintaining-a-session),
[discovery tokens](https://developer.apple.com/documentation/nearbyinteraction/nisession/discoverytoken),
[entitlement guidance](https://developer.apple.com/forums/thread/796938),
[usage description](https://developer.apple.com/documentation/bundleresources/information-property-list/nsnearbyinteractionusagedescription),
[extended range](https://developer.apple.com/documentation/nearbyinteraction/extending-advanced-direction-finding-and-ranging),
[UWB accuracy study](https://arxiv.org/html/2303.11220).