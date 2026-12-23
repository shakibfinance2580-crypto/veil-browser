# Veil Android — Build Contract

Gradle root: android/ (inside veil-browser repo). Package: app.veil.browser.
Kotlin + Jetpack Compose Material3. minSdk 26, target/compileSdk 35.
Versions: AGP 8.7.3, Kotlin 2.0.21 (compose compiler plugin), Compose BOM 2024.12.01,
activity-compose 1.9.3, androidx.webkit 1.12.1, lifecycle-viewmodel-compose 2.8.7.
JDK 17, Gradle wrapper 8.9 (parent generates wrapper). No Hilt/Room — keep deps minimal.

## Files & owners
- A1 config: android/settings.gradle.kts, android/build.gradle.kts, android/gradle.properties,
  android/app/build.gradle.kts, android/app/proguard-rules.pro
- A2 UI: app/src/main/java/app/veil/browser/MainActivity.kt (ONLY this file; all composables here)
- A3 engine: .../BrowserEngine.kt
- A4 store: .../Store.kt
- A5 manifest/res/docs/CI: app/src/main/AndroidManifest.xml, res/values/*, res/drawable/ic_launcher_foreground.xml,
  res/mipmap-anydpi-v26/ic_launcher.xml, res/xml/*, docs/ANDROID.md (repo root docs), .github/workflows/build-android.yml

## Shared API (code against exactly)
Store.kt:
- data class Profile(id: String, name: String, icon: String, color: Long, createdAt: Long,
    blockTrackers: Boolean = true, blockThirdPartyCookies: Boolean = true,
    javaScript: Boolean = true, userAgent: String = "", httpsOnly: Boolean = false)
- data class HistoryEntry(profileId: String, url: String, title: String, at: Long)
- data class Bookmark(profileId: String, url: String, title: String, at: Long)
- class VeilStore(context: Context) {
    var profiles: List<Profile>; var activeProfileId: String
    var history: List<HistoryEntry>; var bookmarks: List<Bookmark>
    var licenseToken: String?; var darkTheme: Boolean
    fun save(); fun addHistory(e: HistoryEntry); fun isPremium(): Boolean; fun maxProfiles(): Int }
  Persistence: single JSON file veil-data.json in filesDir via org.json. Default profile "Personal".
  isPremium via License.verify(licenseToken).
- object License { fun verify(token: String?): Boolean; fun email(token: String?): String? }
  Ed25519 token base64url(payload).base64url(sig), payload {email,tier,iat,exp,jti}.
  Public key: same as desktop src/core/license.ts EMBEDDED_PUBLIC_KEY_PEM (read it, embed base64 DER).
  Android: KeyFactory.getInstance("Ed25519") + Signature.getInstance("Ed25519") — API 33+.
  Below API 33 return false with comment. NEVER throw.
- fun normalizeInput(input: String): String  (in Store.kt; URL or DuckDuckGo search, block javascript:/data:/file:)

BrowserEngine.kt:
- object TrackerBlocker { fun isTracker(url: String): Boolean; val count: Int (domains) }
  ~80 tracker domains, host suffix match.
- class TabState(val id: String, val profileId: String) {
    var webView: WebView? = null; var url by mutableStateOf("about:blank");
    var title by mutableStateOf("New Tab"); var progress by mutableStateOf(0);
    var loading by mutableStateOf(false); var canBack by mutableStateOf(false); var canForward by mutableStateOf(false);
    var blockedCount by mutableStateOf(0) }
  (androidx.compose.runtime mutableStateOf in engine is OK)
- fun createWebView(context: Context, tab: TabState, profile: Profile, store: VeilStore,
    onNavigate: (TabState) -> Unit, onNewTab: (String) -> Unit): WebView
  - Multi-profile: if WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE),
    ProfileStore.getInstance().getOrCreateProfile("veil-"+profile.id) + WebViewCompat.setProfile.
    Guard all with try/catch; fall back gracefully (single profile) — note in code.
  - Settings: javaScriptEnabled=profile.javaScript, domStorage, database, safeBrowsing,
    third-party cookies per profile via CookieManager, custom UA if set, mixed content never allow.
  - WebViewClient: shouldInterceptRequest block trackers if profile.blockTrackers (count++),
    shouldOverrideUrlLoading: http/https load, httpsOnly upgrade, tel/mailto/intent -> external via Intent, block file/javascript.
    onPageStarted/Finished/doUpdateVisitedHistory update tab state + onNavigate callback.
  - WebChromeClient: progress, title, window.open -> onNewTab.
  - Download listener: system DownloadManager to Downloads/Veil, toast.
  - File chooser + permission requests: deny by default except... keep simple: deny geolocation/media (document).

MainActivity.kt:
- ComponentActivity, Compose Material3 dark/light per store.darkTheme, Veil gradient branding.
- Screens (bottom nav or top chips): Browser, Profiles, Privacy, Bookmarks, History, Premium, Settings.
  Browser screen: tab strip (chips + new tab), address bar, WebView via AndroidView (active tab),
  bottom toolbar back/forward/reload/home/tabs/bookmark, progress bar, new-tab home page
  (logo, search, quick links) when tab url is about:blank — WebView hidden then.
- Profiles: list, create (limit store.maxProfiles(), error if reached), switch (new tab in profile), delete (confirm dialog), rename maybe.
- Privacy: toggles per active profile (trackers, 3rd-party cookies, JS, HTTPS-only), UA text field, clear site data (WebStorage/CookieManager per profile if multi-profile else global — be honest in UI text), blocked count.
- Premium: status, license paste + activate (License.verify), free vs premium.
- Settings: dark theme toggle, about/version, clear history.
- Back press: WebView back first, else default. State held in activity via remember + store; save on changes.
- Every button real. No mock controls.

Manifest: INTERNET, ACCESS_NETWORK_STATE, POST_NOTIFICATIONS(optional), MainActivity exported
launcher, configChanges orientation|screenSize|keyboardHidden, usesCleartextTraffic=false,
allowBackup=false, label Veil Browser, icon @mipmap/ic_launcher, theme @style/Theme.Veil.
