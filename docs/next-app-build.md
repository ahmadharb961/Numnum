# Next app build: to-do list

Changes that need a new iPhone / Android build (they can't be done from the website).
Do these the next time the apps are rebuilt for any reason.

## 1. Voice on Android (Ask numnum and Explore)

The Android app has no microphone permission, so the web view can't record. Until it does,
tapping the mic on Android opens the keyboard so customers use the keyboard's own mic
(`micBlockedInApp()` in `src/components/customer/voice-input.tsx`).

- In `android/app/src/main/AndroidManifest.xml`, next to the other `uses-permission` lines, add:
  ```xml
  <uses-permission android:name="android.permission.RECORD_AUDIO" />
  <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
  ```
- Then change `micBlockedInApp()` so it only returns true for Android app versions older than the
  new build (read the app version, e.g. from the user agent or the Capacitor App plugin), so new
  installs record directly like the iPhone app, and old installs keep the keyboard fallback.
- In the Play Console data safety form, declare audio recording (used for voice ordering, not stored).

## 2. iPhone microphone message

`ios/App/App/Info.plist` → `NSMicrophoneUsageDescription` says only
"Restaurants record sound with their reels." Change it to mention voice ordering, e.g.
"numnum uses the microphone so you can order and search by voice, and so restaurants can record
sound with their reels."

## 3. numnum's own new-order ring (instead of the phone's short notification sound)

With the app closed or the phone locked, iPhone and Android play their default notification sound
for numnum's new-order push (`sound: "default"` in `src/server/native-push.ts`). The loud
"ka-ching" ring (`src/components/dashboard/order-sound.ts`) only plays while the dashboard is open.
Until then, unaccepted orders re-alert every minute for 5 minutes (`src/server/order-reminders.ts`).

- Export the ring as a sound file of up to 30 seconds: `order.caf` for iPhone, `order.wav` for Android.
- iPhone: add `order.caf` to the app bundle (Xcode, App target → Copy Bundle Resources). Set the
  new-order push to `sound: "order.caf"` (only for new-order pushes to restaurants).
- Android: put `order.wav` in `android/app/src/main/res/raw/`. Create a new notification channel
  (e.g. `orders_ring`) with that sound: Android only sets a channel's sound when the channel is
  created. Send new-order pushes on that channel with `sound: "order"`.
- Optional: the "Time Sensitive" notifications capability on iPhone, so new orders get through
  Focus modes (`"interruption-level": "time-sensitive"` in the push).

## 4. Android opening screen (same look as the iPhone)

On Android 12 and newer, the system draws the opening screen itself: it shows the app icon (the
small orange square) in the middle, because the launch theme sets no splash colour or icon
(`android/app/src/main/res/values/styles.xml`, `AppTheme.NoActionBarLaunch`). The iPhone shows the
orange screen with the white logo (`ios/App/App/Assets.xcassets/Splash.imageset`).

- In `AppTheme.NoActionBarLaunch` add
  `<item name="windowSplashScreenBackground">#ff5412</item>`,
  `<item name="windowSplashScreenAnimatedIcon">@drawable/splash_logo</item>` (a vector of the white
  logo `public/logo/numnum-stack-white.svg`, sized for Android's 240 dp icon area: logo about
  96 dp wide, centred) and `<item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>`.
- iPhone: the owner wants the big logo gone from the very first screen. Replace every image in
  `ios/App/App/Assets.xcassets/Splash.imageset` with a plain orange (#ff5412) image, no logo, and
  on Android use a transparent `windowSplashScreenAnimatedIcon` (and a plain orange `splash.png`).
  Then the only logo anyone sees is the web opening animation (small logo dropping in).
