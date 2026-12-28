# App build 1.1 (app generation 2)

Built, waiting for the owner to test via TestFlight and Google Play internal testing before any
store submission. The site recognises this build by `NumnumApp/2` in the user agent, so older
installs keep working exactly as before.

## In this build
1. **Native reel player** (the main change). Reels are played by the phone's own video engine
   (AVPlayer on iPhone, Media3/ExoPlayer on Android), drawn behind the transparent web page where
   each reel's `<video>` is. Code: `ios/App/App/ReelPlayerPlugin.swift`,
   `android/app/src/main/java/me/numnum/app/ReelPlayerPlugin.java`, web side
   `src/lib/native-reels.ts`. Without the plugin (website, old app installs) nothing changes.
   Reel timings report `engine: "app"` for these, so the two can be compared.
2. **Opening screen**: orange with the small white logo, the same on iPhone and every Android version.
3. **Voice ordering on Android**: RECORD_AUDIO permission; `micBlockedInApp()` only blocks generation 1.
4. **iPhone microphone text** mentions voice ordering.
5. **numnum's order ring** for new-order pushes (and reminders): `order.wav` (Android channel
   `orders_ring`), `order.caf` (iPhone). Push messages with `ring: true`.
6. Version **1.1** on both stores.
7. **Scene startup on iPhone** (`SceneDelegate.swift`, `UIApplicationSceneManifest` in Info.plist).
   Codemagic builds with the newest Xcode (iOS 27 SDK), and apps built with it that don't use
   Apple's scene startup are stopped by iOS at launch (TestFlight build 1.1 (5) crashed in
   `_UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption`). Links that open the app
   are forwarded to Capacitor from the scene delegate.

## Status (28 Dec 2026)

| Item | iPhone | Android |
|---|---|---|
| Opens without crashing (scene startup) | Tested on a real phone: OK (1.1 build 6) | Not tested yet |
| Native reel player | Tested on a real phone: plays, 0.25 s median start, 0 freezes (Wi-Fi). Slow Wi-Fi: to test | Compiles; not tested on a phone yet |
| Opening animation (logo drops in) | Tested: OK | Not tested yet |
| Voice ordering mic | iPhone already had it | Not tested yet |
| numnum order ring (phone locked) | Not tested yet | Not tested yet |

## Before submitting to the stores (all must pass on the owner's phones)
1. Android 1.1 (version code 7) installed from Internal testing: opens, reels play with picture and sound,
   swipe, tap to pause/play, hold for 2x, other app and back.
2. iPhone: the same, on slow Wi-Fi and on 4G.
3. A TEST ORDER to a demo restaurant with its phone locked: the ka-ching ring plays (both phones).
4. Ask numnum mic on Android.
Anything failing is fixed and retested before submitting. Builds already on the stores are not affected
by any of this until 1.1 is released.

## Proposed, not yet in the build (owner to decide)
- Links that open the app (Universal Links / App Links): needs the Play app-signing SHA-256 and Associated
  Domains on the Apple App ID. Adding it means one more build and retest.
  Play app signing key (classical, in use) SHA-256:
  E0:F9:36:15:39:77:60:F9:D9:74:96:F8:55:20:9A:87:69:82:D0:25:5D:20:CC:88:3E:FE:89:0F:25:C1:D6:78
  Previous app signing key SHA-256: still needed (current installs use it).
- The phone's own Share menu in the Android app (Capacitor Share plugin). One more build and retest.

## Testing checklist (on a real phone, before submitting)
- Reels: start fast, swipe instantly, tap to pause / tap to play, hold an edge for 2x, sound on/off,
  going to another app and back, Wi-Fi and 4G.
- Ask numnum mic on Android; the opening screen on both.
- A TEST ORDER to a demo restaurant with the app closed: the ring plays.
