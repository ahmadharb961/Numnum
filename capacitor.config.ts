import type { CapacitorConfig } from "@capacitor/cli";

// The numnum app (App Store / Google Play): a native shell around numnum.me, so updates to the
// website reach the app right away. "NumnumApp" in the user agent lets the site know it's
// running inside the app (no "add to home screen" prompts there).
const config: CapacitorConfig = {
  appId: "me.numnum.app",
  appName: "numnum",
  webDir: "app-shell",
  server: {
    url: process.env.CAP_SERVER_URL || "https://numnum.me",
    androidScheme: "https",
    errorPath: "index.html",
  },
  // The number is the app build generation: the site turns on what needs the newer build
  // (2: Android microphone, numnum's own order ring, the native reel player) only where it's there.
  appendUserAgent: "NumnumApp/2",
  backgroundColor: "#ff5412",
  android: { allowMixedContent: false },
  ios: { contentInset: "never", limitsNavigationsToAppBoundDomains: false },
  plugins: {
    SplashScreen: { launchShowDuration: 900, backgroundColor: "#ff5412", showSpinner: false },
    // Show notifications even while the app is open (e.g. a new order while on another screen).
    PushNotifications: { presentationOptions: ["badge", "sound", "banner", "list"] },
  },
};

export default config;
