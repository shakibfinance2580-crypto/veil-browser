# Veil Browser for Android

Veil Browser on Android is a Kotlin + Jetpack Compose app built on the system
Android WebView (Chromium-based). Package: `app.veil.browser`.
Minimum Android version: 8.0 (API 26). Target: Android 15 (API 35).

## Features

- **Tabs** — tab strip, new-tab home page with search and quick links,
  back/forward/reload/home, progress bar.
- **Profiles** — create, switch, and delete profiles (Free: 2, Premium: 10).
  Each profile has its own privacy settings (tracker blocking, third-party
  cookies, JavaScript, HTTPS-only mode, custom user agent), history, and
  bookmarks.
- **Profile isolation depends on your device's WebView.** When the installed
  WebView supports the AndroidX WebKit multi-profile API, each Veil profile
  gets its own WebView profile with separate cookies and site storage. If the
  WebView on your device does not support multi-profile, all profiles share
  one cookie/storage jar — profiles then only separate settings, history, and
  bookmarks. This is a platform limitation, not something the app can work
  around.
- **Tracker blocking** — requests to a curated list of ~80 known tracker
  domains are blocked per profile, with a blocked-request counter. This is a
  small curated list, not a full filter list like EasyList.
- **Privacy controls** — per-profile toggles for tracker blocking,
  third-party cookies, JavaScript, and HTTPS-only upgrades; custom user
  agent; clear site data.
- **Bookmarks and history** — stored locally per profile, in a single JSON
  file in the app's private storage. Nothing is synced or sent anywhere.
- **Downloads** — handed to the Android system DownloadManager and saved to
  `Downloads/Veil`.
- **Premium license** — the same Ed25519-signed license keys as desktop
  (Free: 2 profiles, Premium: 10). License verification uses the platform
  Ed25519 implementation, which requires **Android 13 (API 33) or newer**.
  On older Android versions a license cannot be verified and the app stays on
  the Free tier.
- **Dark/light theme** toggle.

## Installing the APK

CI builds a **debug APK** (signed with the standard Android debug key). It is
fully installable for testing but is not a Play Store release build.

1. Download the `veil-browser-android-debug-apk` artifact from the GitHub
   Actions run (or build it yourself, below) and unzip it to get the `.apk`.
2. Copy the APK to your phone and open it.
3. Android will ask to allow installing unknown apps for the app you opened
   it from (Files, Chrome, etc.). Allow it, then tap **Install**.
4. If Play Protect warns about an unknown developer, choose
   **Install anyway** — this is expected for a sideloaded debug build.

## Building from source

Requirements: JDK 17 and the Android SDK (API 35 platform + build-tools).
Android Studio can also open the `android/` folder directly.

```sh
cd android
./gradlew assembleDebug
# APK: app/build/outputs/apk/debug/app-debug.apk
```

The GitHub Actions workflow `.github/workflows/build-android.yml` does the
same on every push that touches `android/**` and uploads the APK as the
`veil-browser-android-debug-apk` artifact.

## Limitations vs desktop

Honest list — Android is not at desktop parity yet:

- **No per-profile proxy.** Android WebView has no supported per-profile
  proxy API (the old reflection hacks are unreliable and unsupported), so
  the desktop proxy + fail-closed feature is **not** available on Android
  yet. Use a system-wide VPN/proxy app if you need one.
- **Profile isolation is device-dependent** (see above) — desktop session
  partitions always isolate; Android multi-profile depends on the installed
  WebView version.
- **No fingerprint protection** (canvas noise etc. from desktop is not
  implemented on Android).
- **Site permissions are denied by default** — geolocation, camera, and
  microphone requests from websites are refused; there is no permission
  prompt UI yet.
- **Clearing site data** is per-profile only when WebView multi-profile is
  available; otherwise it clears the shared storage for all profiles.
- **Smaller tracker list** (~80 domains vs ~134 on desktop), no custom
  filter lists.
- **Cleartext HTTP is blocked at the app level**
  (`usesCleartextTraffic=false`); sites without HTTPS may fail to load
  unless HTTPS-only upgrading can reach them over HTTPS.
- **No auto-update.** Install new APKs manually over the old one.
- **Backups are disabled** (`allowBackup=false`), so profiles/history do not
  transfer via Android cloud backup.
- The debug APK is **not Play Store signed** and cannot be published as-is.
