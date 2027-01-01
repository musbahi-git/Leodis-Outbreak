# Playtesting Leodis: Outbreak on an iPhone

This is the shortest route from an iPhone to a real game, using the live server and the
browser client. It needs no Apple account, no Xcode, no signing certificate and no App Store
review.

There are four possible routes. They solve different problems.

| Route | Cost | What you need | Best for |
| --- | --- | --- | --- |
| Safari browser client | Free | The public HTTPS URL and an internet connection | Testing GPS, joining, hosting, the live map and a solo game today |
| Home Screen web app | Free | Safari and the public HTTPS URL | An app icon and full-screen play without Apple signing; it is still a web app, not a native binary |
| Xcode Personal Team | Free | A Mac, Xcode and a cable | Testing a native Unity build on your own iPhone; the install expires after 7 days |
| TestFlight | Paid Apple Developer Program membership, 99 USD per year | A signed native build and App Store Connect | Sending a native build to other testers or keeping it installed longer |

For the current goal, use Safari first. The browser client talks to the same authoritative server
and uses the same HTTP contract as the Unity client, so it tests the real game loop rather than a
mock. Once location works there, the Home Screen app is the closest app-like install available
without an Apple account or a signed native build.

## Safari route: no install

1. Open <https://leodis-outbreak.onrender.com/play> in **Safari**. The first request can take
   about a minute because the free Render instance sleeps when idle.
2. Tap **Check location**.
3. When Safari asks, choose **Allow**. Leave **Precise Location** on.
4. Wait for a line like `Location ready: 53.80657, -1.55579 · ±8 m.` The coordinates and
   accuracy are read from the phone's real location. Nothing is typed in or substituted.
5. Enter a name and tap **Playtest here**.

The playtest creates a real solo game on the server, centred on the phone's current position.
It has a 300 m play area, lasts 20 minutes and assigns no hunters. The map and the
`Your position: live` caption then show that the phone's GPS is reaching the server. This works
anywhere, not only beside Woodhouse Moor.

For a normal game, **Host a game** creates a lobby at the default Woodhouse Moor play area, or
the admin panel can choose another Leeds preset. A normal hunt needs two players; a solo host
cannot start one. The dedicated **Playtest here** button is the supported one-phone route.

In the lobby, **Share invite** uses the iOS share sheet when Safari provides it, with a link that
prefills the session code. If the browser cannot share, it copies the link instead. The other
player still needs to enter a name and allow location before joining. **How to play** on the home
screen explains the runner, hunter, reveal and capture rules without leaving the page.

### iPhone settings if location is blocked

Geolocation is only available on secure HTTPS pages in supporting browsers
([MDN Geolocation API](https://developer.mozilla.org/en-US/docs/Web/API/Geolocation_API)).
The public Render URL is HTTPS, so do not replace it with a local `http://` address for iPhone
testing.

If **Check location** reports a problem:

1. Open **Settings > Privacy & Security > Location Services** and make sure Location Services
   is on. Apple documents this path in [Manage Location Services settings](https://support.apple.com/en-gb/guide/personal-safety/ips9bf20ad2f/web).
2. Open **Settings > Apps > Safari > Location** and choose **Ask** or **Allow**. On older iOS
   versions the path is **Settings > Safari > Location**. Apple documents both the Safari
   location control and per-site exceptions in [Browse the web privately in Safari on iPhone](https://support.apple.com/en-gb/guide/iphone/iphb01fc3c85/ios).
3. In Safari, open the page menu on the Leodis tab, choose **Website Settings**, then set
   **Location** to **Allow**.
4. Return to the page, reload it and tap **Check location** again.

If the page says it cannot get a fix, move outdoors or near a window. A first GPS fix can take
longer indoors. Turning Location Services off and on again, or leaving the page open for a few
seconds, can also help the phone obtain a fresh fix.

### What to expect during play

- Keep Safari in the foreground. iOS can suspend a backgrounded tab and pause location updates;
  this is an operating-system restriction, not a server failure.
- During a hunt the page asks the browser to keep the screen awake where the Screen Wake Lock API
  is available, and reacquires it when the page returns or is restored from cache. If it is
  unavailable or refused, the game continues normally and the screen may sleep.
- If the screen locks and the GPS watch goes quiet, the client requests a fresh fix and rebuilds
  the watch when the page becomes visible again. Background play is not supported.
- The normal Woodhouse Moor area has a 280 m radius. A tester standing outside it receives
  boundary warnings and can eventually be eliminated. That is the game rule working, not a
  broken location. Use **Playtest here** to centre a real practice game on the current position.
- Start in a normal Safari tab. If that works, install the Home Screen app described below for a
  more app-like launcher. Testing the Safari tab first keeps the variables down.

### Testing the proximity warning

The warning only goes to a hunted runner, and only when the server measures a hunter within
60 m. That needs two real devices: host on one, join second on the iPhone so it becomes the
runner, then start the game with both devices close together. Within 30 seconds the iPhone shows
"A zombie is nearby!" with the hunter's name and distance. Vibration is used where the browser
supports it; iOS Safari does not expose that API, so expect the banner only.

For a notification while the tab is in the background, add the client to the Home Screen first
(see below), open it from there, tap **Enable alerts** and allow notifications. iOS only grants
Web Push to installed web apps on iOS 16.4 or later. A closed tab, a sleeping phone or a denied
permission all suppress the notification, while the in-page warning still appears whenever the
tab is open.

### Troubleshooting

| Symptom | What to check |
| --- | --- |
| The page takes a long time to open | The free Render instance was asleep. Wait for the first request, then reload if needed. |
| `Location only works on an HTTPS page` | You are on a local HTTP address. Use the public HTTPS URL. |
| `Location is blocked for this site` | Check Safari's location permission for the site and the iPhone Location Services setting, then reload. |
| `Your phone cannot get a location fix` | Turn on Location Services and Precise Location; try outdoors or near a window. |
| Location is ready but a normal game eliminates you | You are outside the selected play area. Use **Playtest here**, or have the organiser choose an area containing you. |
| The page loads but the map does not | Check the internet connection and reload. Map tiles are fetched separately from the game server. |

## Home Screen app

The game now ships a web app manifest, a full-screen display mode and a proper icon set. Safari
can install it to the Home Screen with no Apple account, signing certificate, Xcode or payment.
It is still the browser client inside a standalone window, not a native IPA and not the Unity
client.

1. Open <https://leodis-outbreak.onrender.com/play> in **Safari**.
2. Tap **Check location**, allow location, and confirm a real fix appears. Doing this before
   installing keeps the first location test in the most reliable place.
3. Tap the **Share** button, scroll down and tap **Add to Home Screen**. Apple documents this
   flow in [Turn a website into an app in Safari on iPhone](https://support.apple.com/en-gb/guide/iphone/iphea86e5236/ios).
4. Keep **Open as Web App** turned on, then tap **Add**.
5. Open the new **Leodis** icon from the Home Screen and tap **Check location** again.

The icon is served from the game server and the app starts at `/play`. The install does not make
the game playable offline: sessions, positions and the map still come from the live server.

### Installed-app location on iOS 26

Installed Home Screen web apps can behave differently from a Safari tab. Apple's developer forums
contain a current report of an installed web app returning `PERMISSION_DENIED` on iOS 26 while
Safari on the same phone works, with the permission prompt sometimes returning after it was
already allowed ([Apple Developer Forums](https://developer.apple.com/forums/thread/804381)).
That is a platform bug report, not a behaviour this repository has reproduced on a physical
iPhone.

If the installed app cannot get a fix but Safari can:

1. Confirm **Settings > Privacy & Security > Location Services** is on and Safari is allowed to
   use location.
2. Close the Home Screen app, reopen it and tap **Check location** once more.
3. Use the Safari tab for the playtest and report the installed-app failure. The game deliberately
   has no fallback that invents a position.

## Native app routes

These are only needed when testing the Unity app itself. The browser client and the Home Screen
app do not replace a native-build test.

### Free: Xcode Personal Team

A free Apple Account can install and test an app on your own devices through Xcode. Apple calls
this a **Personal Team**. It does not need a paid membership, but provisioning expires after
seven days, so the app must be rebuilt and reinstalled. Apple documents the limits and expiry in
[Developer account overview](https://developer.apple.com/help/account/basics/about-your-developer-account/).

This route requires a Mac with Xcode, a cable and the iPhone. It cannot be done from Windows or
from this repository's server environment. The Unity-side build steps are in
[IOS-RELEASE.md](IOS-RELEASE.md).

### Paid: TestFlight

TestFlight is part of the Apple Developer Program, which costs 99 USD per year. Apple states that
an Apple Developer Program membership is required to use distribution methods including
TestFlight ([Apple distribution documentation](https://developer.apple.com/documentation/xcode/distribution)),
and lists TestFlight as a paid-program feature ([Apple Developer Program](https://developer.apple.com/programs/)).
It is not a free route and it still requires a signed native build first.

There is no general student discount on the Apple Developer Program. Apple's enrollment FAQ says
students can use Xcode and test on their own devices without membership, but must join the
program to distribute apps; accredited educational institutions can enroll with a fee waiver,
which is a decision for the institution rather than an individual student
([Apple program enrollment](https://developer.apple.com/help/account/membership/program-enrollment/),
[Apple fee waiver terms](https://developer.apple.com/support/fee-waiver/)).

## Recommendation

Use the Safari route first because it is the most reliable place to diagnose location. Then add
the same page to the Home Screen for an app icon and full-screen play. Both routes are free and
need no Apple account, signing, Mac or payment. Use the Xcode Personal Team later if the native
Unity app needs device verification, and consider TestFlight only when there is a signed build
worth distributing to other testers.

## Honest limits

- The browser client has been driven end to end with a controlled browser geolocation signal,
  including the solo playtest, a live server position and automatic recovery after a watch
  timeout. That signal came from browser automation, not a physical GPS receiver.
- It has not been run on a physical iPhone from this environment. The iPhone-specific settings
  above are documented from Apple's guidance, not a claim that the device path was observed here.
- The manifest, icon files and iPhone metadata are served by the real server and covered by the
  test suite. The Add to Home Screen flow and installed-app location have not been observed on a
  physical iPhone.
- The Home Screen app is a web app, not a native binary. No native iOS build or TestFlight build
  exists in this repository. The native routes describe how to test one once a signed build is
  produced.
