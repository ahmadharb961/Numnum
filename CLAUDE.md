# Rules from the owner (always follow)

## App builds: never without asking first
The iPhone (App Store) and Android (Google Play) apps load https://numnum.me, so website changes
need no app build. Anything that needs a new app build or a store review must NOT be done without
asking the owner first, and saying clearly up front that it needs a build. The owner does not want
to risk an App Store / Google Play review right now.

- Never change `ios/`, `android/`, `capacitor.config.ts`, `app-shell/` or `codemagic.yaml`, and never
  start a Codemagic / store build, without the owner's explicit approval.
- Before building a feature, check whether any part of it depends on the app itself (launch screen,
  permissions such as the microphone, push sounds, app icon, native plugins). If it does, say so
  BEFORE starting, and explain what works without a build and what doesn't.
- Write anything that needs a future build in `docs/next-app-build.md` instead.
