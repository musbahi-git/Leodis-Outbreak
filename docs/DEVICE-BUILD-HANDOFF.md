# Handing the iPhone build to someone with a Mac

Building an installable iPhone app needs macOS and Xcode. Nothing else in this
project does. This page is the whole job for the person with the Mac: about
30 to 45 minutes, almost all of it downloads, no money, no paid Apple account,
and no code to write.

If they hit a wall, the useful thing is the exact error text, not a fix. The
ranging plugin has never been compiled (see [Known rough edges](#known-rough-edges)),
so a build failure there is expected rather than surprising.

## The short version to send them

1. Install Unity Hub, then Unity `6000.6.8f1` with **iOS Build Support** ticked.
2. `git clone https://github.com/musbahi-git/Leodis-Outbreak.git`
3. Open that folder in Unity with `6000.6.8f1`, wait for the import.
4. Menu **Leodis > Setup > Apply iOS Player Settings**.
5. Menu **Leodis > Build > iOS Xcode Project**, which writes `Builds/iOS`.
6. Open `Builds/iOS/Unity-iPhone.xcodeproj` in Xcode.
7. **Signing & Capabilities**: tick *Automatically manage signing*, pick your own
   Apple ID as the team.
8. Plug the iPhone in, unlock it, trust the computer, select it as the
   destination, press Run.
9. On the phone, turn on **Settings > Privacy & Security > Developer Mode**, then
   trust the developer under **Settings > General > VPN & Device Management**.

## What they need before starting

- A Mac, Apple silicon or Intel, with roughly 30 GB free.
- Any free Apple ID. A paid Apple Developer Program membership is not needed; a
  free account signs an app that runs for seven days at a time.
- [Unity Hub](https://unity.com/download), free Personal licence.
- Unity `6000.6.8f1` specifically. The project was last saved with that version,
  and opening it with a different one invites an upgrade prompt and a long
  reimport. In Unity Hub it is under **Installs > Install Editor > Archive**.
- Xcode from the Mac App Store, current version. Open it once after installing so
  it finishes fetching its components, otherwise the first build stalls.
- Git, or just the **Code > Download ZIP** button on the GitHub page.

No other accounts, services, packages or licences are involved. The app talks to
a server that is already running, so there is nothing to set up on that side.

## Step by step

### 1. Unity

In Unity Hub install `6000.6.8f1` and tick **iOS Build Support** in the module
list. That module is what generates the Xcode project; without it the build menu
item reports that iOS support is missing. If Hub asks for a licence, sign in and
take the free Personal one.

### 2. The code

```
git clone https://github.com/musbahi-git/Leodis-Outbreak.git
```

The repository is public, so no GitHub account or invitation is needed. A ZIP
download works equally well.

### 3. Open the project

Unity Hub > **Add** > **Add project from disk** > choose the cloned folder > open
it with `6000.6.8f1`. The first import takes several minutes and is mostly
silent. Let it finish before touching any menu.

### 4. Apply the iOS player settings

Menu **Leodis > Setup > Apply iOS Player Settings**. This writes the location
usage description the app needs and saves the player settings. The Console should
say `Leodis: iOS location usage description applied`.

The bundle identifier is already set to `com.musbahi.leodisoutbreak` and does not
need changing unless Xcode later says it is unavailable (see step 7).

### 5. Build the Xcode project

Menu **Leodis > Build > iOS Xcode Project**. It switches the editor to the iOS
platform and writes an Xcode project to `Builds/iOS`. The first switch can take a
few minutes while assets are reimported for iOS.

The build script also writes the Nearby Interaction usage description into the
generated `Info.plist` and links `NearbyInteraction.framework`, so the Xcode
project should need no hand-editing for the ranging plugin. That script has never
run before, so if the app crashes on its first ranging attempt, that is the first
place to look.

### 6. Open it in Xcode

Open `Builds/iOS/Unity-iPhone.xcodeproj`. Ignore any suggestion to change project
settings; Unity's generated project is meant to look the way it does.

### 7. Signing

Select the **Unity-iPhone** project at the top of the left sidebar, open
**Signing & Capabilities**, tick **Automatically manage signing**, and choose
their own name (Personal Team) in the **Team** dropdown. Xcode creates the
provisioning profile itself.

If Xcode objects that the bundle identifier is not available, change
`com.musbahi.leodisoutbreak` to anything unique, such as
`com.theirname.leodisoutbreak`. Nothing in the code depends on the identifier.

### 8. Run it on the phone

Connect the iPhone by cable, unlock it, and tap **Trust** when the phone asks
whether to trust the computer. Pick the phone in Xcode's destination menu at the
top and press Run. The first build takes a few minutes.

### 9. Developer Mode and trust

A first install on a device needs two things on the phone:

- **Settings > Privacy & Security > Developer Mode**, switched on, then restart
  the phone. The switch only appears once a development build has been installed.
- **Settings > General > VPN & Device Management**, tap the developer entry under
  *Developer App*, and choose **Trust**.

Then open **Leodis: Outbreak** from the home screen.

## What a working run looks like

- The app opens on the home screen with a name field and a join code field.
- The first launch asks for location permission. Allowing it is what puts the
  player on the map; the game never invents a position.
- It talks to `https://leodis-outbreak.onrender.com`, so a game can be created and
  joined straight away. The plan for a two-phone test is in
  [IPHONE-PLAYTEST.md](IPHONE-PLAYTEST.md).

One thing cannot be exercised with a single phone: the phone-to-phone distance
measurement. It only starts when two phones are in the same live session within
20 m of each other, so the Nearby Interaction permission prompt will not appear
during a solo test. That is expected, not a fault.

## Known rough edges

These are the parts most likely to fail, and they are already known:

- `Assets/Plugins/iOS/LeodisRanging.mm` is the Nearby Interaction plugin. It has
  **never been compiled**, because the machine this was written on has no Xcode.
  A compiler error in that file is the single most likely failure, and the error
  text is exactly what is needed to fix it.
- The post-build script that writes the usage description and links the framework
  compiles as part of the Unity project but has **never run**. Its effects are
  unverified until a real build happens.
- Free signing expires after seven days. Re-running from Xcode renews it; nothing
  needs rebuilding in Unity.
- A free Apple ID can only install on a limited number of devices, and Xcode
  registers a device automatically the first time it is used. If several phones
  are tried, that limit is the likely cause of a signing error.

Everything else in the app is the same code that runs in the editor and against
the tested server, so a failure outside those areas is a genuine surprise worth
reporting.

## What to send back

If it works: a photo of the home screen, and one line on whether the location
status shows a fix or a reason there is none.

If it fails: the Xcode error text (select the red message, copy it, or send a
screenshot), which numbered step it happened at, and the last screenful of the
Unity Console if the failure was during the Unity build. Do not spend time
guessing at fixes; a precise error is more useful than an attempted repair.

## The alternative, and why it is not cheaper

The repository also carries a CircleCI configuration that builds an unsigned app
on a hosted Mac. An unsigned build cannot be installed on a phone, and signing it
needs a paid Apple Developer Program account, so it does not remove the need for a
Mac in the free path. [IOS-RELEASE.md](IOS-RELEASE.md) covers both routes in full
for whoever ends up owning the release.
