# Getting Leodis: Outbreak onto an iPhone

This is the part that cannot be done from the repository alone: Apple requires a signed build
that is tied to a specific Apple account and, for a device install outside Xcode, to that
phone's UDID. Everything on the Unity side is already configured; what follows is the account
and signing work.

If the goal is simply to play on the iPhone today, none of this is needed: the game server serves
a browser client at `/play`, which runs on the phone with no Apple account, no Xcode and no
signing, and Safari can install that same page to the Home Screen as a standalone web app. The
Safari and Home Screen routes, iPhone location settings and troubleshooting are in
[IPHONE-PLAYTEST.md](IPHONE-PLAYTEST.md). The routes below are only for a native Unity install.

There are exactly two routes to a native install. Pick one before starting, because they need
different things.

| | Route A — paid programme | Route B — free Apple Account |
| --- | --- | --- |
| Cost | 99 USD per year | Free |
| Hardware needed | Any OS for Unity Build Automation | A Mac with Xcode |
| Build location | Unity Build Automation (cloud) | Your Mac |
| Install lifetime | 1 year (ad hoc profile) | 7 days, then reinstall |
| Testers | Up to 100 devices per year per product family | Just you, on your own devices |
| TestFlight | Yes | No |

## Route A — Apple Developer Program

### 1. Enrol

1. Go to [developer.apple.com/programs/enroll](https://developer.apple.com/programs/enroll/)
   and enrol as an **Individual** (the simplest option for one developer; the legal name becomes
   the seller name, which does not matter for a private test build).
2. Pay the 99 USD annual fee. Enrolment usually completes within 24–48 hours; sometimes Apple
   asks for ID verification.

The fee waiver on that page is only for nonprofit organisations, accredited educational
institutions and government entities — Apple explicitly excludes individuals and sole traders,
so a student email does not reduce the fee ([Apple fee waiver terms](https://developer.apple.com/support/fee-waiver/)).
If Leeds Beckett ever enrols as an organisation, students can be added as Authorized Student
Developers under the university's membership, but that is the university's decision, not
something you can set up yourself.

### 2. Register the app identifier

1. Sign in to [developer.apple.com/account](https://developer.apple.com/account/) and open
   **Certificates, Identifiers & Profiles > Identifiers**.
2. Register a new **App ID** with the bundle ID `com.musbahi.leodisoutbreak`, exactly matching
   `ProjectSettings > Player > iOS > Bundle Identifier` in the project.
3. No special capabilities are needed. Location permission is a usage description, not an
   entitlement, so there is nothing to tick.

### 3. Register the iPhone

1. Find the UDID. Connect the iPhone to a Mac and open Finder, select the phone, and click the
   line under its name until it cycles to the identifier, then right-click to copy. On Windows,
   Apple Devices or Apple Configurator shows the same value.
2. In the developer portal open **Devices** and add the UDID. Ad hoc installs only work on
   devices listed here, up to 100 per product family per membership year.

### 4. Create the signing material

1. **Certificates > +** and choose **Apple Distribution** (or **iOS Distribution** on older
   portals). Follow the CSR steps with Keychain Access on a Mac, download the `.cer`, and
   export the certificate and private key from Keychain as a password-protected `.p12`.
2. **Profiles > +**, choose **Ad Hoc**, select the App ID from step 2, the distribution
   certificate from step 4.1, and the device from step 3. Download the `.mobileprovision`.

Keep both files out of Git. They are credentials. `.gitignore` already excludes common
certificate extensions, and nothing in this repo needs them to build.

### 5. Upload the credentials to Unity Build Automation

1. In the Unity Cloud dashboard open **Build Automation > Credentials** (or the iOS signing
   section of the build target) and add the `.p12` with its password, and the
   `.mobileprovision`.
2. Point the iOS build target at this repository, the `main` branch, and the
   `Assets/_Project/Scenes/Bootstrap.unity` scene.
3. Set the distribution type to **Ad Hoc** for direct device installs, or **App Store** if you
   intend to use TestFlight.
4. Build. The output is an `.ipa`.

### 6. Install the `.ipa`

- **Mac:** open Finder, select the connected iPhone, and drag the `.ipa` onto the device pane,
  or use **Apple Configurator**.
- **Windows:** install Apple Devices from the Microsoft Store, or use Apple Configurator if you
  have access to a Mac. Cloud install services such as Diawi also work, but they require
  uploading the build to a third party, which is your call to make.

The first launch will show the location prompt with the text from
`PlayerSettings.iOS.locationUsageDescription` — "Leodis Outbreak uses your location to place
you on the map during a live game." If that prompt never appears, the usage description is
missing from the built `Info.plist`; re-run **Leodis > Setup > Apply iOS Player Settings** and
rebuild.

### 7. Optional: TestFlight

TestFlight avoids UDIDs entirely. Create an app record in App Store Connect with the same
bundle ID, upload the build, and add yourself as an internal tester. Internal testing needs no
review; builds expire after 90 days. External testing needs a Beta App Review and is not worth
it for a private play test.

## Route B — free, with a Mac

This is the only no-cost native-install route and it does not need a paid account.

1. On the Mac, install Xcode from the App Store and sign in with your Apple Account in
   **Xcode > Settings > Accounts**.
2. In Unity, run **Leodis > Build > iOS Xcode Project**. It applies the iOS player settings and
   writes an Xcode project to `Builds/iOS`.
3. Open `Builds/iOS/Unity-iPhone.xcodeproj`.
4. Select the **Unity-iPhone** target > **Signing & Capabilities**, tick
   **Automatically manage signing**, choose your personal team, and set a unique bundle
   identifier if Xcode complains that `com.musbahi.leodisoutbreak` is taken (personal teams
   must use a bundle ID no one else has claimed).
5. Connect the iPhone, select it as the run destination, and press Run. On iOS 16 or later you
   must first enable **Settings > Privacy & Security > Developer Mode** on the phone and reboot.
6. The app installs and runs for seven days. After that the icon stops launching until you run
   it from Xcode again.

Free provisioning is fine for testing the game end to end, including GPS, but it is not a way
to hand the build to anyone else.

## Testing checklist on the native device

For the verified browser playtest path, use [IPHONE-PLAYTEST.md](IPHONE-PLAYTEST.md). The checklist
below is for the Unity app once a native build exists.

1. Launch the app. The home screen should show **Ready**, the name field and the session code
   field.
2. Type a name, tap **Host a game**, and confirm a six-character code appears in the share
   panel. Screenshot it.
3. Allow location when prompted. If you deny it, the game must stay usable in demo mode and the
   status line should say so rather than hanging.
4. To test a real game alone in the native client, start the hosted session. The Unity client
   requests practice mode when the lobby has fewer than two players, giving a solo session with
   no hunters; that path is compiled and covered by editor checks, but not device-tested. For a
   verified one-phone test now, use the browser's **Playtest here** button as described in
   [IPHONE-PLAYTEST.md](IPHONE-PLAYTEST.md).
5. To test with two phones, join the same code from the second device and start from the host.
   Walk apart and confirm the radar only updates other runners at reveal time.

Record what actually happened. Anything not exercised on a device is untested, including the
online path, regardless of what compiles.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| "No signing certificate found" in Build Automation | The `.p12` was not uploaded, or its password is wrong. |
| Install fails with "cannot be installed" | The phone's UDID is not in the ad hoc profile, or the profile was regenerated after the build. |
| Location prompt never appears | Missing `NSLocationWhenInUseUsageDescription`; run the iOS player settings menu item. |
| App launches but every request fails | The server URL is unreachable from the phone's network, or the free host is asleep. Open the URL in Safari first. |
| Build succeeds, app shows a black screen | The Bootstrap scene is not the first scene in Build Profiles; re-run **Leodis > Setup > Rebuild Bootstrap Scene**. |
