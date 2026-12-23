package app.veil.browser

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.SslErrorHandler
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream

/**
 * Veil Browser Android engine.
 *
 * Profile isolation uses AndroidX WebKit multi-profile (WebViewFeature.MULTI_PROFILE,
 * available on recent WebView providers). When the device's WebView provider does not
 * support multi-profile, all profiles share the default WebView profile — cookies and
 * site storage are then NOT isolated between Veil profiles. This fallback is graceful
 * (the browser keeps working) but weaker; the UI should say so honestly.
 *
 * Memory: createWebView receives an Activity context because WebView needs one for
 * dialogs (JS alerts, file chooser, permission prompts). The WebView therefore holds
 * that Activity while the tab exists; the caller must destroy the WebView (and clear
 * TabState.webView) when the tab closes or the Activity is destroyed, otherwise the
 * Activity leaks. Long-lived helpers here (DownloadManager, CookieManager) are only
 * touched through applicationContext.
 */

/** Curated tracker/ad domain blocklist with host suffix matching. */
object TrackerBlocker {
    private val domains: Set<String> = setOf(
        // Google ads / analytics
        "doubleclick.net", "googlesyndication.com", "googleadservices.com",
        "google-analytics.com", "googletagmanager.com", "googletagservices.com",
        "adservice.google.com", "pagead2.googlesyndication.com",
        // Meta
        "connect.facebook.net", "facebook.net", "graph.facebook.com",
        // Amazon ads
        "amazon-adsystem.com", "aax.amazon-adsystem.com",
        // Microsoft / Bing
        "bat.bing.com", "clarity.ms", "ads.microsoft.com",
        // Twitter/X, LinkedIn, TikTok, Snapchat, Pinterest ads
        "ads-twitter.com", "analytics.twitter.com", "ads.linkedin.com",
        "snap.licdn.com", "analytics.tiktok.com", "ads.tiktok.com",
        "tr.snapchat.com", "ct.pinterest.com", "ads.pinterest.com",
        // Ad networks / exchanges
        "adnxs.com", "adsrvr.org", "criteo.com", "criteo.net", "taboola.com",
        "outbrain.com", "pubmatic.com", "rubiconproject.com", "openx.net",
        "casalemedia.com", "smartadserver.com", "adform.net", "bidswitch.net",
        "33across.com", "sharethrough.com", "indexww.com", "gumgum.com",
        "media.net", "adsymptotic.com", "adroll.com", "quantserve.com",
        "scorecardresearch.com", "moatads.com", "doubleverify.com", "adsafeprotected.com",
        // Analytics / session recording / A-B testing
        "hotjar.com", "fullstory.com", "mixpanel.com", "segment.io", "segment.com",
        "amplitude.com", "heap.io", "logrocket.com", "mouseflow.com", "smartlook.com",
        "optimizely.com", "vwo.com", "crazyegg.com", "chartbeat.com", "parsely.com",
        "newrelic.com", "nr-data.net", "sentry.io", "bugsnag.com",
        // Tag / consent / fingerprinting
        "cookielaw.org", "onetrust.com", "trustarc.com", "fingerprintjs.com",
        "fpjs.io", "iovation.com", "threatmetrix.com",
        // Mobile attribution / push
        "appsflyer.com", "adjust.com", "branch.io", "kochava.com",
        "onesignal.com", "pushwoosh.com", "intercom.io", "drift.com",
        "crisp.chat", "tawk.to", "zdassets.com",
        // Misc trackers
        "yandex.ru", "mc.yandex.ru", "baidu.com", "hm.baidu.com",
        "statcounter.com", "histats.com", "clicky.com", "matomo.cloud",
        "plausible.io", "umami.is", "cloudflareinsights.com",
    )

    /** Number of blocked domains in the list. */
    val count: Int get() = domains.size

    /** True if [url]'s host is, or is a subdomain of, a listed tracker domain. */
    fun isTracker(url: String): Boolean {
        val host = try {
            Uri.parse(url).host?.lowercase()
        } catch (e: Exception) {
            null
        } ?: return false
        if (host in domains) return true
        // Suffix match: walk parent domains (a.b.example.com -> b.example.com -> example.com)
        var idx = host.indexOf('.')
        while (idx >= 0 && idx < host.length - 1) {
            val parent = host.substring(idx + 1)
            if (parent in domains) return true
            idx = host.indexOf('.', idx + 1)
        }
        return false
    }
}

/** Observable per-tab state for Compose. */
class TabState(val id: String, val profileId: String) {
    var webView: WebView? = null
    var url by mutableStateOf("about:blank")
    var title by mutableStateOf("New Tab")
    var progress by mutableStateOf(0)
    var loading by mutableStateOf(false)
    var canBack by mutableStateOf(false)
    var canForward by mutableStateOf(false)
    var blockedCount by mutableStateOf(0)
}

private val mainHandler = Handler(Looper.getMainLooper())

private fun emptyResponse(): WebResourceResponse =
    WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0)))

/**
 * Create a fully configured WebView for [tab] under [profile].
 *
 * [context] should be an Activity context (WebView dialogs need it); see the file
 * header for the leak tradeoff. [onNavigate] fires on page start/finish and history
 * updates so the caller can record history. [onNewTab] receives URLs from
 * window.open / target=_blank.
 */
@SuppressLint("SetJavaScriptEnabled")
fun createWebView(
    context: Context,
    tab: TabState,
    profile: Profile,
    store: VeilStore,
    onNavigate: (TabState) -> Unit,
    onNewTab: (String) -> Unit,
): WebView {
    val appContext = context.applicationContext
    val webView = WebView(context)

    // --- Profile isolation (androidx.webkit multi-profile), graceful fallback ---
    var multiProfileActive = false
    try {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            ProfileStore.getInstance().getOrCreateProfile("veil-" + profile.id)
            WebViewCompat.setProfile(webView, "veil-" + profile.id)
            multiProfileActive = true
        }
    } catch (e: Exception) {
        // Older WebView provider: fall back to the shared default profile.
        multiProfileActive = false
    }

    // --- Settings ---
    webView.settings.apply {
        javaScriptEnabled = profile.javaScript
        domStorageEnabled = true
        databaseEnabled = true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            safeBrowsingEnabled = true
        }
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        allowFileAccess = false
        allowContentAccess = false
        @Suppress("DEPRECATION")
        allowFileAccessFromFileURLs = false
        @Suppress("DEPRECATION")
        allowUniversalAccessFromFileURLs = false
        setSupportZoom(true)
        builtInZoomControls = true
        displayZoomControls = false
        loadWithOverviewMode = true
        useWideViewPort = true
        mediaPlaybackRequiresUserGesture = true
        javaScriptCanOpenWindowsAutomatically = true // routed to onNewTab, not popups
        setSupportMultipleWindows(true)
        if (profile.userAgent.isNotBlank()) {
            userAgentString = profile.userAgent
        }
    }
    webView.layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
    )

    // --- Cookies: third-party per profile setting ---
    try {
        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(webView, !profile.blockThirdPartyCookies)
    } catch (e: Exception) {
        // CookieManager unavailable on exotic providers; browsing still works.
    }

    fun syncNavState(view: WebView) {
        tab.canBack = view.canGoBack()
        tab.canForward = view.canGoForward()
        view.url?.let { if (it.isNotBlank()) tab.url = it }
        view.title?.let { if (it.isNotBlank()) tab.title = it }
    }

    webView.webViewClient = object : WebViewClient() {
        override fun shouldInterceptRequest(
            view: WebView,
            request: WebResourceRequest,
        ): WebResourceResponse? {
            if (profile.blockTrackers && TrackerBlocker.isTracker(request.url.toString())) {
                // Intercept runs on a background thread; Compose state on main.
                mainHandler.post { tab.blockedCount++ }
                return emptyResponse()
            }
            return null
        }

        override fun shouldOverrideUrlLoading(
            view: WebView,
            request: WebResourceRequest,
        ): Boolean {
            val uri = request.url
            val scheme = uri.scheme?.lowercase() ?: return true
            return when (scheme) {
                "http" -> {
                    if (profile.httpsOnly) {
                        view.loadUrl(uri.buildUpon().scheme("https").build().toString())
                        true
                    } else {
                        false
                    }
                }
                "https", "about" -> false
                // Dangerous / local schemes never load in-page.
                "javascript", "data", "file", "content", "blob", "view-source" -> true
                // External apps: dialer, mail, maps, store, explicit intents.
                "tel", "mailto", "sms", "smsto", "geo", "market", "intent" -> {
                    try {
                        val intent = if (scheme == "intent") {
                            Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME)
                        } else {
                            Intent(Intent.ACTION_VIEW, uri)
                        }
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        appContext.startActivity(intent)
                    } catch (e: ActivityNotFoundException) {
                        mainHandler.post {
                            Toast.makeText(appContext, "No app found for this link", Toast.LENGTH_SHORT).show()
                        }
                    } catch (e: Exception) {
                        // Malformed intent URI etc. — swallow, stay in browser.
                    }
                    true
                }
                else -> true // Unknown scheme: block rather than guess.
            }
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            tab.loading = true
            if (!url.isNullOrBlank()) tab.url = url
            syncNavState(view)
            onNavigate(tab)
        }

        override fun onPageFinished(view: WebView, url: String?) {
            tab.loading = false
            tab.progress = 100
            if (!url.isNullOrBlank()) tab.url = url
            syncNavState(view)
            try {
                CookieManager.getInstance().flush()
            } catch (e: Exception) {
                // ignore
            }
            onNavigate(tab)
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
            if (!url.isNullOrBlank()) tab.url = url
            syncNavState(view)
            if (!isReload) onNavigate(tab)
        }

        override fun onReceivedSslError(
            view: WebView,
            handler: SslErrorHandler,
            error: SslError,
        ) {
            // Never proceed past a certificate error.
            handler.cancel()
            mainHandler.post {
                Toast.makeText(
                    appContext,
                    "Blocked: invalid security certificate",
                    Toast.LENGTH_LONG,
                ).show()
            }
        }
    }

    webView.webChromeClient = object : WebChromeClient() {
        override fun onProgressChanged(view: WebView, newProgress: Int) {
            tab.progress = newProgress
            tab.loading = newProgress in 1..99
        }

        override fun onReceivedTitle(view: WebView, title: String?) {
            if (!title.isNullOrBlank()) tab.title = title
        }

        override fun onCreateWindow(
            view: WebView,
            isDialog: Boolean,
            isUserGesture: Boolean,
            resultMsg: Message,
        ): Boolean {
            // Capture the target URL via a throwaway WebView, open as a real tab.
            val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
            val capture = WebView(appContext)
            capture.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    v: WebView,
                    request: WebResourceRequest,
                ): Boolean {
                    onNewTab(request.url.toString())
                    v.destroy()
                    return true
                }
            }
            transport.webView = capture
            resultMsg.sendToTarget()
            return true
        }

        override fun onPermissionRequest(request: PermissionRequest) {
            // Camera/mic/protected-media denied by default (documented limitation).
            request.deny()
        }

        override fun onGeolocationPermissionsShowPrompt(
            origin: String,
            callback: GeolocationPermissions.Callback,
        ) {
            callback.invoke(origin, false, false)
        }

        override fun onShowFileChooser(
            webView: WebView,
            filePathCallback: ValueCallback<Array<Uri>>,
            fileChooserParams: FileChooserParams,
        ): Boolean {
            // File upload not supported yet; cancel cleanly so the page doesn't hang.
            filePathCallback.onReceiveValue(null)
            return true
        }
    }

    // --- Downloads via system DownloadManager -> Downloads/Veil ---
    webView.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
        try {
            val fileName = URLUtil.guessFileName(url, contentDisposition, mimeType)
            val request = DownloadManager.Request(Uri.parse(url)).apply {
                setMimeType(mimeType)
                if (!userAgent.isNullOrBlank()) addRequestHeader("User-Agent", userAgent)
                try {
                    val cookies = CookieManager.getInstance().getCookie(url)
                    if (!cookies.isNullOrBlank()) addRequestHeader("Cookie", cookies)
                } catch (e: Exception) {
                    // download proceeds without cookies
                }
                setTitle(fileName)
                setDescription("Downloading via Veil Browser")
                setNotificationVisibility(
                    DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED,
                )
                setDestinationInExternalPublicDir(
                    Environment.DIRECTORY_DOWNLOADS,
                    "Veil/$fileName",
                )
            }
            val manager =
                appContext.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            manager.enqueue(request)
            Toast.makeText(appContext, "Downloading $fileName", Toast.LENGTH_SHORT).show()
        } catch (e: Exception) {
            Toast.makeText(appContext, "Download failed", Toast.LENGTH_SHORT).show()
        }
    }

    tab.webView = webView
    // Reference kept for clarity: multiProfileActive tells callers (via future API)
    // whether isolation is real on this device; currently the fallback is silent
    // in-engine and surfaced honestly in docs/UI copy.
    @Suppress("UNUSED_VARIABLE")
    val isolationActive = multiProfileActive
    return webView
}
