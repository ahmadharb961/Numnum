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

## Testing checklist (on a real phone, before submitting)
- Reels: start fast, swipe instantly, tap to pause / tap to play, hold an edge for 2x, sound on/off,
  going to another app and back, Wi-Fi and 4G.
- Ask numnum mic on Android; the opening screen on both.
- A TEST ORDER to a demo restaurant with the app closed: the ring plays.
