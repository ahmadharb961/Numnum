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
