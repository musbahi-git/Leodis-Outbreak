# Android release and device testing

The Unity project is already configured for Android: package `com.musbahi.leodisoutbreak`,
minimum SDK 26, portrait only, debug signing. `Assets/_Project/Scripts/Editor/AndroidBuildSetup.cs`
adds the two menu items that finish the job, mirroring the iOS setup script.

A debug APK was built locally on 1 January 2027 with Unity 6000.6.8f1 and checked with the Android
SDK tools. It has not been installed or launched, because no Android device was attached. The rest
of this document covers rebuilding it and testing it on hardware.

## What the editor script does

| Menu item | Effect |
| --- | --- |
| **Leodis > Setup > Apply Android Player Settings** | Re-applies the package identifier and minimum SDK if `ProjectSettings.asset` was ever reset, forces APK output rather than an App Bundle, saves assets. |
| **Leodis > Build > Android APK** | Switches the active build target to Android, builds the Bootstrap scene, writes `Builds/Android/LeodisOutbreak.apk`, and logs the result or the reason it could not build. |

Both refuse to run with a clear console error if the Android Build Support module is missing, rather
than half-building. No keystore is read, written or committed: debug builds use the debug keystore
Unity generates locally, and `*.keystore` / `*.jks` are in `.gitignore`.

The pre-build entry point, for Unity Build Automation, is:

```
-executeMethod LeodisOutbreak.EditorTools.AndroidBuildSetup.Apply
```

## Verified local build — 1 January 2027

`Builds/Android/LeodisOutbreak.apk` was rebuilt in batch mode with Unity 6000.6.8f1 after the
live-hunt screen-sleep change. It is 32,230,696 bytes, SHA-256
`7BB5066FA119B6027C7D8254BF0449191205D9D92F53A4454AF9CB4C6F4C16D5`, and is ignored by Git.
Android build-tools 36.0.0 reported:

- Package `com.musbahi.leodisoutbreak`, version 0.1.0 (version code 1), label "Leodis: Outbreak".
- Minimum SDK 26, target and compile SDK 36; launcher
  `com.unity3d.player.UnityPlayerGameActivity`.
- Native code for `arm64-v8a` only.
- A valid APK Signature Scheme v2 signature from the Android Debug certificate. This is a debug
  build, not a store or release build.
- Successful `zipalign` verification with 4-byte alignment.

These are static checks of the artifact. The APK has not been installed or launched: no Android
device was attached. Use the checklist below to record what happens on real hardware.

## Route A — build an APK locally

1. In Unity Hub, add **Android Build Support** to 6000.6.8f1, including the **Android SDK & NDK
   Tools** and **OpenJDK** sub-modules. This is a large download.
2. Open the project and let scripts compile.
3. **Leodis > Setup > Rebuild Bootstrap Scene** if the scene has not been generated yet.
4. **Leodis > Setup > Apply Android Player Settings**.
5. **Leodis > Build > Android APK**. The console ends with the APK path and size, or the errors.
6. Copy `Builds/Android/LeodisOutbreak.apk` to the phone (USB, Drive, a chat message to yourself),
   open it, and allow installs from that source when Android asks.

With the phone connected over USB and developer mode enabled, install without copying:

```bash
adb install -r Builds/Android/LeodisOutbreak.apk
```

## Route B — Unity Build Automation

The **Android-Development** target already exists with a Windows builder, an auto-generated debug
keystore and APK output (see `docs/WORKFLOW.md`).

1. Set the pre-build method to `LeodisOutbreak.EditorTools.AndroidBuildSetup.Apply` in the target.
2. Trigger a build from the dashboard and download the APK artifact.
3. Install it on the phone as in Route A.

Build minutes are metered, so check the current allowance before enabling scheduled builds.

## Pointing the app at a server

The app reads `GameConfig.DefaultServerUrl`, currently
`https://leodis-outbreak.onrender.com`. The server is deployed there on Render's free tier, so
the address answers after a cold start; open it in a browser before testing to wake it.
Two ways to change it without editing code:

- Set **Server Url Override** on the `App` object in the Bootstrap scene.
- The value is also stored in `PlayerPrefs` under `leodis.serverUrl` when set at runtime.

Use the deployed HTTPS URL when one exists. For a server on your own Wi-Fi the phone needs the
computer's LAN address (`http://192.168.x.x:8080`), not `localhost`, and both must be on the same
network.

Android 9 and later block cleartext HTTP by default, so a LAN `http://` address will fail on a
modern phone even though the server is reachable. Options, in order of preference:

1. Use an HTTPS server: the deployed host, or a tunnel such as Cloudflare Tunnel or ngrok in front
   of the local server.
2. For a debug-only build, add a network security config that permits cleartext to your LAN
   address. This is deliberately not committed, because it would weaken every build that ships.

The location permission prompt comes from `ACCESS_FINE_LOCATION`, which Unity adds when
`Input.location` is used. Denying it leaves the offline demo working; only online play needs GPS.

## Test checklist for the first Android build

1. App installs and launches to the home screen without a permissions dialog.
2. The offline demo runs: Start, timer counts down, reveals fire, captures appear, End shows a
   result.
3. Host an online game: the lobby shows a six-character code.
4. Join that code from the browser client at `/play` on another device: both players appear.
5. Start with two players: one becomes a hunter, the other a runner, and the reveal timer counts.
6. Grant location when prompted and confirm the map dot follows you.
7. Lock the phone for a minute, unlock, and confirm the session resumes rather than hanging.
