package app.veil.browser

import android.os.Bundle
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebStorage
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.launch

// Veil Browser for Android — all UI in this file (see android/CONTRACT.md).
// Engine: BrowserEngine.kt (TabState, createWebView, TrackerBlocker).
// Data:   Store.kt (VeilStore, Profile, License, normalizeInput).

private val VeilPurple = Color(0xFF6D5DF6)
private val VeilTeal = Color(0xFF14C8A8)
private val VeilGradient = Brush.linearGradient(listOf(VeilPurple, VeilTeal))

private enum class Screen(val label: String, val glyph: String) {
    Browser("Browser", "🌐"), Profiles("Profiles", "👤"), Privacy("Privacy", "🛡️"),
    Bookmarks("Saved", "🔖"), History("History", "🕘"), Premium("Premium", "⭐"),
    Settings("Settings", "⚙️")
}

private val ProfileIcons = listOf("🦊", "🐼", "🦉", "🐙", "🚀", "💼", "🎓", "🎮", "🏠", "✈️")
private val ProfileColors = listOf(
    0xFF6D5DF6L, 0xFF14C8A8L, 0xFFF59E0BL, 0xFFEF4444L,
    0xFF3B82F6L, 0xFFEC4899L, 0xFF22C55EL, 0xFF64748BL
)
private val QuickLinks = listOf(
    "YouTube" to "https://www.youtube.com", "DuckDuckGo" to "https://duckduckgo.com",
    "GitHub" to "https://github.com", "X" to "https://x.com",
    "Wikipedia" to "https://www.wikipedia.org", "Gmail" to "https://mail.google.com"
)
private const val DesktopUa =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { VeilApp(onExit = { finish() }) }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun VeilApp(onExit: () -> Unit) {
    val context = LocalContext.current
    val store = remember { VeilStore(context.applicationContext) }
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    val focusManager = LocalFocusManager.current

    var dataVersion by remember { mutableIntStateOf(0) } // bump to recompose after store mutations
    var dark by remember { mutableStateOf(store.darkTheme) }
    var screen by remember { mutableStateOf(Screen.Browser) }
    val tabs = remember { mutableStateListOf<TabState>() }
    var activeTabId by remember { mutableStateOf<String?>(null) }
    var showTabOverview by remember { mutableStateOf(false) }

    fun persist() { store.save(); dataVersion++ }
    fun toast(msg: String) { scope.launch { snackbar.showSnackbar(msg) } }
    @Suppress("UNUSED_EXPRESSION") dataVersion // read: screens recompose on store change

    val activeProfile: Profile = store.profiles.firstOrNull { it.id == store.activeProfileId }
        ?: store.profiles.first()
    val activeTab: TabState? = tabs.firstOrNull { it.id == activeTabId }
        ?: tabs.firstOrNull { it.profileId == activeProfile.id }

    fun profileOf(tab: TabState): Profile =
        store.profiles.firstOrNull { it.id == tab.profileId } ?: activeProfile

    fun recordHistory(tab: TabState) {
        val url = tab.url
        if (!url.startsWith("http://") && !url.startsWith("https://")) return
        val last = store.history.firstOrNull()
        if (last != null && last.profileId == tab.profileId && last.url == url) return
        store.addHistory(HistoryEntry(tab.profileId, url, tab.title, System.currentTimeMillis()))
        dataVersion++
    }

    fun newTab(profileId: String, url: String? = null): TabState {
        val tab = TabState(UUID.randomUUID().toString(), profileId)
        tabs.add(tab); activeTabId = tab.id
        // WebView is created lazily when shown; BrowserScreen loads tab.url then.
        if (url != null) tab.url = normalizeInput(url)
        return tab
    }

    fun ensureWebView(tab: TabState) {
        if (tab.webView == null) {
            tab.webView = createWebView(
                context, tab, profileOf(tab), store,
                onNavigate = { recordHistory(it) },
                onNewTab = { url -> newTab(tab.profileId, url); screen = Screen.Browser }
            )
        }
    }

    fun navigate(tab: TabState, input: String) {
        val url = normalizeInput(input)
        if (url == "about:blank" || url.isBlank()) {
            tab.webView?.stopLoading(); tab.webView?.loadUrl("about:blank")
            tab.url = "about:blank"; tab.title = "New Tab"; tab.loading = false; tab.progress = 0
        } else {
            ensureWebView(tab)
            tab.url = url
            tab.webView?.loadUrl(url)
        }
        focusManager.clearFocus()
    }

    fun closeTab(tab: TabState) {
        val idx = tabs.indexOf(tab)
        tab.webView?.let { wv ->
            (wv.parent as? ViewGroup)?.removeView(wv); wv.stopLoading(); wv.destroy()
        }
        tab.webView = null
        tabs.remove(tab)
        if (activeTabId == tab.id) {
            val next = tabs.getOrNull(idx.coerceAtMost(tabs.lastIndex))
                ?.takeIf { it.profileId == activeProfile.id }
                ?: tabs.lastOrNull { it.profileId == activeProfile.id }
            activeTabId = next?.id ?: newTab(activeProfile.id).id
        }
    }

    fun switchProfile(profile: Profile) {
        store.activeProfileId = profile.id; persist()
        val existing = tabs.lastOrNull { it.profileId == profile.id }
        activeTabId = existing?.id ?: newTab(profile.id).id
        screen = Screen.Browser
        toast("Switched to ${profile.name}")
    }

    LaunchedEffect(Unit) {
        if (tabs.isEmpty()) newTab(activeProfile.id)
    }

    BackHandler {
        when {
            showTabOverview -> showTabOverview = false
            screen != Screen.Browser -> screen = Screen.Browser
            activeTab?.webView?.canGoBack() == true -> activeTab.webView?.goBack()
            tabs.count { it.profileId == activeProfile.id } > 1 && activeTab != null -> closeTab(activeTab)
            else -> onExit()
        }
    }

    val colors = if (dark) darkColorScheme(
        primary = VeilPurple, secondary = VeilTeal,
        background = Color(0xFF0E0F1A), surface = Color(0xFF171A2B)
    ) else lightColorScheme(
        primary = VeilPurple, secondary = Color(0xFF0B8A73),
        background = Color(0xFFF6F7FC), surface = Color.White
    )

    MaterialTheme(colorScheme = colors) {
        Scaffold(
            snackbarHost = { SnackbarHost(snackbar) },
            bottomBar = {
                NavigationBar {
                    Screen.entries.forEach { s ->
                        NavigationBarItem(
                            selected = screen == s,
                            onClick = { screen = s },
                            icon = { Text(s.glyph, fontSize = 18.sp) },
                            label = { Text(s.label, fontSize = 10.sp, maxLines = 1) }
                        )
                    }
                }
            }
        ) { padding ->
            Box(Modifier.fillMaxSize().padding(padding)) {
                when (screen) {
                    Screen.Browser -> BrowserScreen(
                        store = store, tabs = tabs, activeTab = activeTab,
                        activeProfile = activeProfile,
                        onSelectTab = { activeTabId = it.id },
                        onCloseTab = { closeTab(it) },
                        onNewTab = { newTab(activeProfile.id) },
                        onNavigate = { tab, input -> navigate(tab, input) },
                        ensureWebView = { ensureWebView(it) },
                        onToggleBookmark = { tab -> toggleBookmark(store, tab) { persist() }; toast(bookmarkToast(store, tab)) },
                        isBookmarked = { tab -> store.bookmarks.any { it.profileId == tab.profileId && it.url == tab.url } },
                        onShowTabs = { showTabOverview = true },
                        onOpenProfiles = { screen = Screen.Profiles }
                    )
                    Screen.Profiles -> ProfilesScreen(
                        store = store, activeProfile = activeProfile,
                        onSwitch = { switchProfile(it) },
                        onChanged = { persist() },
                        onDeleted = { deleted ->
                            tabs.filter { it.profileId == deleted.id }.toList().forEach { t ->
                                t.webView?.let { wv -> (wv.parent as? ViewGroup)?.removeView(wv); wv.destroy() }
                                tabs.remove(t)
                            }
                            if (store.activeProfileId == deleted.id) {
                                store.activeProfileId = store.profiles.first().id
                                activeTabId = tabs.lastOrNull { it.profileId == store.activeProfileId }?.id
                                    ?: newTab(store.activeProfileId).id
                            }
                            persist()
                        },
                        toast = { toast(it) }
                    )
                    Screen.Privacy -> PrivacyScreen(
                        profile = activeProfile,
                        blockedThisTab = activeTab?.blockedCount ?: 0,
                        onChanged = { updated ->
                            store.profiles = store.profiles.map { if (it.id == updated.id) updated else it }
                            persist()
                            // Apply live where WebView allows it.
                            tabs.filter { it.profileId == updated.id }.forEach { t ->
                                t.webView?.settings?.javaScriptEnabled = updated.javaScript
                                t.webView?.settings?.userAgentString =
                                    updated.userAgent.ifBlank { null }
                            }
                        },
                        toast = { toast(it) }
                    )
                    Screen.Bookmarks -> BookmarksScreen(
                        store = store, profile = activeProfile,
                        onOpen = { url ->
                            val tab = activeTab ?: newTab(activeProfile.id)
                            navigate(tab, url); screen = Screen.Browser
                        },
                        onChanged = { persist() }, toast = { toast(it) }
                    )
                    Screen.History -> HistoryScreen(
                        store = store, profile = activeProfile,
                        onOpen = { url ->
                            val tab = activeTab ?: newTab(activeProfile.id)
                            navigate(tab, url); screen = Screen.Browser
                        },
                        onChanged = { persist() }, toast = { toast(it) }
                    )
                    Screen.Premium -> PremiumScreen(
                        store = store, onChanged = { persist() }, toast = { toast(it) }
                    )
                    Screen.Settings -> SettingsScreen(
                        store = store, dark = dark,
                        onDarkChange = { dark = it; store.darkTheme = it; persist() },
                        onChanged = { persist() }, toast = { toast(it) }
                    )
                }
            }
        }

        if (showTabOverview) {
            TabOverviewDialog(
                tabs = tabs.filter { it.profileId == activeProfile.id },
                activeTabId = activeTab?.id,
                onSelect = { activeTabId = it.id; showTabOverview = false },
                onClose = { closeTab(it) },
                onNewTab = { newTab(activeProfile.id); showTabOverview = false },
                onDismiss = { showTabOverview = false }
            )
        }
    }
}

private fun toggleBookmark(store: VeilStore, tab: TabState, after: () -> Unit) {
    if (!tab.url.startsWith("http")) return
    val existing = store.bookmarks.firstOrNull { it.profileId == tab.profileId && it.url == tab.url }
    store.bookmarks = if (existing != null) store.bookmarks - existing
    else listOf(Bookmark(tab.profileId, tab.url, tab.title, System.currentTimeMillis())) + store.bookmarks
    after()
}

private fun bookmarkToast(store: VeilStore, tab: TabState): String =
    if (store.bookmarks.any { it.profileId == tab.profileId && it.url == tab.url })
        "Bookmark saved" else "Bookmark removed"

// ---------------------------------------------------------------- Browser

@Composable
private fun BrowserScreen(
    store: VeilStore,
    tabs: List<TabState>,
    activeTab: TabState?,
    activeProfile: Profile,
    onSelectTab: (TabState) -> Unit,
    onCloseTab: (TabState) -> Unit,
    onNewTab: () -> Unit,
    onNavigate: (TabState, String) -> Unit,
    ensureWebView: (TabState) -> Unit,
    onToggleBookmark: (TabState) -> Unit,
    isBookmarked: (TabState) -> Boolean,
    onShowTabs: () -> Unit,
    onOpenProfiles: () -> Unit
) {
    val profileTabs = tabs.filter { it.profileId == activeProfile.id }
    Column(Modifier.fillMaxSize()) {
        // Tab strip
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())
                .padding(horizontal = 8.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            profileTabs.forEach { tab ->
                val selected = tab.id == activeTab?.id
                Surface(
                    shape = RoundedCornerShape(20.dp),
                    color = if (selected) MaterialTheme.colorScheme.primary
                    else MaterialTheme.colorScheme.surfaceVariant,
                    modifier = Modifier.clickable { onSelectTab(tab) }
                ) {
                    Row(
                        Modifier.padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            tab.title.ifBlank { "New Tab" }, maxLines = 1,
                            overflow = TextOverflow.Ellipsis, fontSize = 13.sp,
                            color = if (selected) MaterialTheme.colorScheme.onPrimary
                            else MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.width(110.dp)
                        )
                        Text(
                            "✕", fontSize = 13.sp,
                            color = if (selected) MaterialTheme.colorScheme.onPrimary
                            else MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.clip(CircleShape)
                                .clickable { onCloseTab(tab) }.padding(4.dp)
                        )
                    }
                }
            }
            Surface(
                shape = CircleShape, color = MaterialTheme.colorScheme.surfaceVariant,
                modifier = Modifier.clickable { onNewTab() }
            ) { Text("＋", Modifier.padding(horizontal = 10.dp, vertical = 5.dp), fontSize = 15.sp) }
        }

        if (activeTab == null) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Button(onClick = onNewTab) { Text("New tab") }
            }
            return@Column
        }

        AddressBar(activeTab, activeProfile, onNavigate, onOpenProfiles)

        if (activeTab.loading) {
            if (activeTab.progress in 1..99) LinearProgressIndicator(
                progress = { activeTab.progress / 100f }, modifier = Modifier.fillMaxWidth()
            ) else LinearProgressIndicator(Modifier.fillMaxWidth())
        }

        Box(Modifier.weight(1f).fillMaxWidth()) {
            if (activeTab.url == "about:blank" || activeTab.url.isBlank()) {
                NewTabHome(store, activeProfile, activeTab) { onNavigate(activeTab, it) }
            } else {
                key(activeTab.id) {
                    AndroidView(
                        modifier = Modifier.fillMaxSize(),
                        factory = { ctx ->
                            ensureWebView(activeTab)
                            val wv = activeTab.webView!!
                            (wv.parent as? ViewGroup)?.removeView(wv)
                            if (activeTab.url.startsWith("http") &&
                                (wv.url.isNullOrBlank() || wv.url == "about:blank")
                            ) wv.loadUrl(activeTab.url)
                            wv
                        },
                        update = { wv ->
                            if (activeTab.url.startsWith("http") &&
                                (wv.url.isNullOrBlank() || wv.url == "about:blank")
                            ) wv.loadUrl(activeTab.url)
                        }
                    )
                    DisposableEffect(activeTab.id) {
                        onDispose {
                            activeTab.webView?.let { (it.parent as? ViewGroup)?.removeView(it) }
                        }
                    }
                }
            }
        }

        // Bottom toolbar
        Surface(color = MaterialTheme.colorScheme.surface, shadowElevation = 4.dp) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 2.dp),
                horizontalArrangement = Arrangement.SpaceEvenly,
                verticalAlignment = Alignment.CenterVertically
            ) {
                ToolButton("‹", activeTab.canBack) { activeTab.webView?.goBack() }
                ToolButton("›", activeTab.canForward) { activeTab.webView?.goForward() }
                ToolButton(if (activeTab.loading) "✕" else "⟳", true) {
                    if (activeTab.loading) activeTab.webView?.stopLoading()
                    else activeTab.webView?.reload()
                }
                ToolButton("⌂", true) { onNavigate(activeTab, "about:blank") }
                ToolButton(if (isBookmarked(activeTab)) "★" else "☆",
                    activeTab.url.startsWith("http")) { onToggleBookmark(activeTab) }
                Box(
                    Modifier.clip(RoundedCornerShape(8.dp)).clickable { onShowTabs() }
                        .border(1.5.dp, MaterialTheme.colorScheme.onSurface, RoundedCornerShape(8.dp))
                        .padding(horizontal = 8.dp, vertical = 2.dp)
                ) { Text("${profileTabs.size}", fontWeight = FontWeight.Bold, fontSize = 14.sp) }
            }
        }
    }
}

@Composable
private fun ToolButton(glyph: String, enabled: Boolean, onClick: () -> Unit) {
    Text(
        glyph, fontSize = 24.sp,
        color = if (enabled) MaterialTheme.colorScheme.onSurface
        else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.3f),
        modifier = Modifier.clip(CircleShape)
            .clickable(enabled = enabled) { onClick() }
            .padding(horizontal = 14.dp, vertical = 6.dp)
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AddressBar(
    tab: TabState, profile: Profile,
    onNavigate: (TabState, String) -> Unit, onOpenProfiles: () -> Unit
) {
    var text by remember(tab.id) { mutableStateOf("") }
    var focused by remember(tab.id) { mutableStateOf(false) }
    LaunchedEffect(tab.url, focused) {
        if (!focused) text = if (tab.url == "about:blank") "" else tab.url
    }
    val secure = tab.url.startsWith("https://")
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Box(
            Modifier.size(34.dp).clip(CircleShape).background(Color(profile.color))
                .clickable { onOpenProfiles() },
            contentAlignment = Alignment.Center
        ) { Text(profile.icon, fontSize = 16.sp) }
        OutlinedTextField(
            value = text, onValueChange = { text = it }, singleLine = true,
            placeholder = { Text("Search or enter address", fontSize = 14.sp) },
            leadingIcon = {
                Text(
                    when { secure -> "🔒"; tab.url.startsWith("http://") -> "⚠️"; else -> "🛡️" },
                    fontSize = 14.sp
                )
            },
            trailingIcon = {
                if (tab.blockedCount > 0) Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.secondaryContainer
                ) {
                    Text(
                        "🛡 ${tab.blockedCount}", fontSize = 11.sp,
                        modifier = Modifier.padding(horizontal = 7.dp, vertical = 3.dp)
                    )
                }
            },
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go
            ),
            keyboardActions = KeyboardActions(onGo = { onNavigate(tab, text) }),
            shape = RoundedCornerShape(24.dp),
            modifier = Modifier.weight(1f).onFocusChanged { focused = it.isFocused }
        )
    }
}

@Composable
private fun NewTabHome(
    store: VeilStore, profile: Profile, tab: TabState, onOpen: (String) -> Unit
) {
    var query by remember { mutableStateOf("") }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState())
            .padding(horizontal = 24.dp, vertical = 28.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Box(
            Modifier.size(84.dp).clip(RoundedCornerShape(24.dp)).background(VeilGradient),
            contentAlignment = Alignment.Center
        ) { Text("V", color = Color.White, fontSize = 48.sp, fontWeight = FontWeight.Bold) }
        Spacer(Modifier.height(14.dp))
        Text("Veil Browser", fontSize = 26.sp, fontWeight = FontWeight.Bold)
        Text(
            "One browser. Multiple profiles. More control.",
            color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp
        )
        Spacer(Modifier.height(22.dp))
        OutlinedTextField(
            value = query, onValueChange = { query = it }, singleLine = true,
            placeholder = { Text("Search DuckDuckGo or enter address") },
            leadingIcon = { Text("🔍") },
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Uri, imeAction = ImeAction.Search
            ),
            keyboardActions = KeyboardActions(onSearch = { if (query.isNotBlank()) onOpen(query) }),
            shape = RoundedCornerShape(24.dp),
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(14.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            StatChip("${profile.icon} ${profile.name}")
            StatChip(if (store.isPremium()) "⭐ Premium" else "Free · ${store.profiles.size}/${store.maxProfiles()} profiles")
            StatChip("🛡 ${tab.blockedCount} blocked")
        }
        Spacer(Modifier.height(26.dp))
        QuickLinks.chunked(3).forEach { row ->
            Row(
                Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly
            ) {
                row.forEach { (name, url) ->
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        modifier = Modifier.width(96.dp).clip(RoundedCornerShape(16.dp))
                            .clickable { onOpen(url) }.padding(vertical = 10.dp)
                    ) {
                        Box(
                            Modifier.size(52.dp).clip(CircleShape)
                                .background(MaterialTheme.colorScheme.surfaceVariant),
                            contentAlignment = Alignment.Center
                        ) {
                            Text(
                                name.take(1), fontSize = 22.sp, fontWeight = FontWeight.Bold,
                                color = MaterialTheme.colorScheme.primary
                            )
                        }
                        Spacer(Modifier.height(6.dp))
                        Text(name, fontSize = 12.sp, maxLines = 1)
                    }
                }
            }
            Spacer(Modifier.height(8.dp))
        }
    }
}

@Composable
private fun StatChip(text: String) {
    Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceVariant) {
        Text(text, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp))
    }
}

@Composable
private fun TabOverviewDialog(
    tabs: List<TabState>, activeTabId: String?,
    onSelect: (TabState) -> Unit, onClose: (TabState) -> Unit,
    onNewTab: () -> Unit, onDismiss: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Tabs (${tabs.size})") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                tabs.forEach { tab ->
                    Row(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp))
                            .background(
                                if (tab.id == activeTabId)
                                    MaterialTheme.colorScheme.primaryContainer else Color.Transparent
                            )
                            .clickable { onSelect(tab) }.padding(10.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(tab.title.ifBlank { "New Tab" }, maxLines = 1,
                                overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.Medium)
                            Text(tab.url, maxLines = 1, overflow = TextOverflow.Ellipsis,
                                fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Text("✕", modifier = Modifier.clip(CircleShape)
                            .clickable { onClose(tab) }.padding(6.dp))
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onNewTab) { Text("＋ New tab") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Close") } }
    )
}

// ---------------------------------------------------------------- Profiles

@Composable
private fun ScreenTitle(title: String, subtitle: String) {
    Column(Modifier.padding(start = 20.dp, end = 20.dp, top = 20.dp, bottom = 8.dp)) {
        Text(title, fontSize = 24.sp, fontWeight = FontWeight.Bold)
        Text(subtitle, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp)
    }
}

@Composable
private fun ProfilesScreen(
    store: VeilStore, activeProfile: Profile,
    onSwitch: (Profile) -> Unit, onChanged: () -> Unit,
    onDeleted: (Profile) -> Unit, toast: (String) -> Unit
) {
    var editing by remember { mutableStateOf<Profile?>(null) }
    var creating by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf<Profile?>(null) }
    val limit = store.maxProfiles()

    Column(Modifier.fillMaxSize()) {
        ScreenTitle(
            "Profiles",
            "${store.profiles.size} of $limit profiles · ${if (store.isPremium()) "Premium" else "Free plan"}"
        )
        LazyColumn(
            Modifier.weight(1f).padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            items(store.profiles, key = { it.id }) { profile ->
                val active = profile.id == activeProfile.id
                Card(
                    colors = CardDefaults.cardColors(
                        containerColor = if (active) MaterialTheme.colorScheme.primaryContainer
                        else MaterialTheme.colorScheme.surfaceVariant
                    ),
                    modifier = Modifier.fillMaxWidth().clickable { if (!active) onSwitch(profile) }
                ) {
                    Row(
                        Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Box(
                            Modifier.size(48.dp).clip(CircleShape).background(Color(profile.color)),
                            contentAlignment = Alignment.Center
                        ) { Text(profile.icon, fontSize = 22.sp) }
                        Column(Modifier.weight(1f)) {
                            Text(profile.name, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                            Text(
                                if (active) "Active profile" else "Tap to switch",
                                fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        TextButton(onClick = { editing = profile }) { Text("Edit") }
                        TextButton(
                            onClick = {
                                if (store.profiles.size <= 1) toast("Keep at least one profile")
                                else deleting = profile
                            }
                        ) { Text("Delete", color = MaterialTheme.colorScheme.error) }
                    }
                }
            }
        }
        Button(
            onClick = {
                if (store.profiles.size >= limit)
                    toast("Profile limit reached ($limit). Premium allows 10.")
                else creating = true
            },
            modifier = Modifier.fillMaxWidth().padding(16.dp)
        ) { Text("＋ New profile") }
    }

    if (creating || editing != null) {
        ProfileDialog(
            initial = editing,
            onDismiss = { creating = false; editing = null },
            onSave = { name, icon, color ->
                val edit = editing
                if (edit == null) {
                    val p = Profile(
                        UUID.randomUUID().toString(), name, icon, color,
                        System.currentTimeMillis()
                    )
                    store.profiles = store.profiles + p
                    onChanged(); creating = false
                    toast("Profile created"); onSwitch(p)
                } else {
                    store.profiles = store.profiles.map {
                        if (it.id == edit.id) it.copy(name = name, icon = icon, color = color) else it
                    }
                    onChanged(); editing = null; toast("Profile updated")
                }
            }
        )
    }

    deleting?.let { profile ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text("Delete ${profile.name}?") },
            text = {
                Text("Its tabs will close. Bookmarks and history for this profile are removed too. This cannot be undone.")
            },
            confirmButton = {
                TextButton(onClick = {
                    store.profiles = store.profiles.filter { it.id != profile.id }
                    store.bookmarks = store.bookmarks.filter { it.profileId != profile.id }
                    store.history = store.history.filter { it.profileId != profile.id }
                    deleting = null; onDeleted(profile); toast("Profile deleted")
                }) { Text("Delete", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("Cancel") } }
        )
    }
}

@Composable
private fun ProfileDialog(
    initial: Profile?, onDismiss: () -> Unit,
    onSave: (name: String, icon: String, color: Long) -> Unit
) {
    var name by remember { mutableStateOf(initial?.name ?: "") }
    var icon by remember { mutableStateOf(initial?.icon ?: ProfileIcons.first()) }
    var color by remember { mutableStateOf(initial?.color ?: ProfileColors.first()) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (initial == null) "New profile" else "Edit profile") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                OutlinedTextField(
                    value = name, onValueChange = { name = it }, singleLine = true,
                    label = { Text("Profile name") }, modifier = Modifier.fillMaxWidth()
                )
                Row(
                    Modifier.horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    ProfileIcons.forEach { i ->
                        Box(
                            Modifier.size(42.dp).clip(CircleShape)
                                .background(
                                    if (i == icon) MaterialTheme.colorScheme.primaryContainer
                                    else MaterialTheme.colorScheme.surfaceVariant
                                )
                                .clickable { icon = i },
                            contentAlignment = Alignment.Center
                        ) { Text(i, fontSize = 20.sp) }
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ProfileColors.forEach { c ->
                        Box(
                            Modifier.size(32.dp).clip(CircleShape).background(Color(c))
                                .then(
                                    if (c == color) Modifier.border(
                                        3.dp, MaterialTheme.colorScheme.onSurface, CircleShape
                                    ) else Modifier
                                )
                                .clickable { color = c }
                        )
                    }
                }
            }
        },
        confirmButton = {
            TextButton(
                enabled = name.isNotBlank(),
                onClick = { onSave(name.trim(), icon, color) }
            ) { Text(if (initial == null) "Create" else "Save") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } }
    )
}

// ---------------------------------------------------------------- Privacy

@Composable
private fun PrivacyScreen(
    profile: Profile, blockedThisTab: Int,
    onChanged: (Profile) -> Unit, toast: (String) -> Unit
) {
    var ua by remember(profile.id) { mutableStateOf(profile.userAgent) }
    var confirmClear by remember { mutableStateOf(false) }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        ScreenTitle("Privacy Center", "Settings for ${profile.icon} ${profile.name}")
        Card(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer)
        ) {
            Column(Modifier.padding(16.dp)) {
                Text("🛡️ $blockedThisTab trackers blocked in current tab",
                    fontWeight = FontWeight.Bold)
                Text(
                    "Veil blocks ${TrackerBlocker.count} known tracker domains when tracker blocking is on.",
                    fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
        Spacer(Modifier.height(8.dp))
        ToggleRow("Block trackers", "Stop known tracking domains from loading",
            profile.blockTrackers) { onChanged(profile.copy(blockTrackers = it)) }
        ToggleRow("Block third-party cookies", "Cookies only from the site you visit",
            profile.blockThirdPartyCookies) { onChanged(profile.copy(blockThirdPartyCookies = it)) }
        ToggleRow("JavaScript", "Turn off for a stricter, faster web (some sites break)",
            profile.javaScript) { onChanged(profile.copy(javaScript = it)) }
        ToggleRow("HTTPS only", "Upgrade http:// addresses to https://",
            profile.httpsOnly) { onChanged(profile.copy(httpsOnly = it)) }

        Column(Modifier.padding(horizontal = 20.dp, vertical = 12.dp)) {
            Text("Custom user agent", fontWeight = FontWeight.Bold)
            Text(
                "Leave empty for the default. Applies to this profile's tabs.",
                fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(
                value = ua, onValueChange = { ua = it },
                placeholder = { Text("Default") }, modifier = Modifier.fillMaxWidth(),
                minLines = 2
            )
            Spacer(Modifier.height(8.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { ua = "" }) { Text("Default") }
                OutlinedButton(onClick = { ua = DesktopUa }) { Text("Desktop") }
                Button(onClick = {
                    onChanged(profile.copy(userAgent = ua.trim())); toast("User agent saved")
                }) { Text("Apply") }
            }
        }

        Column(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
            Text("Site data", fontWeight = FontWeight.Bold)
            Text(
                "Android WebView stores cookies and site data per profile when multi-profile " +
                    "is supported by your device; clearing here removes cookies and web storage " +
                    "for the browser engine, which may affect other profiles on older devices.",
                fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Spacer(Modifier.height(8.dp))
            OutlinedButton(onClick = { confirmClear = true }) { Text("Clear cookies & site data") }
            Spacer(Modifier.height(24.dp))
        }
    }

    if (confirmClear) {
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            title = { Text("Clear site data?") },
            text = { Text("You will be signed out of websites. Bookmarks and history stay.") },
            confirmButton = {
                TextButton(onClick = {
                    CookieManager.getInstance().removeAllCookies { }
                    CookieManager.getInstance().flush()
                    WebStorage.getInstance().deleteAllData()
                    confirmClear = false; toast("Cookies and site data cleared")
                }) { Text("Clear", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmClear = false }) { Text("Cancel") } }
        )
    }
}

@Composable
private fun ToggleRow(title: String, subtitle: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable { onChange(!checked) }
            .padding(horizontal = 20.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, fontWeight = FontWeight.Medium)
            Text(subtitle, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Switch(checked = checked, onCheckedChange = onChange)
    }
}

// ---------------------------------------------------------------- Saved / History

@Composable
private fun BookmarksScreen(
    store: VeilStore, profile: Profile,
    onOpen: (String) -> Unit, onChanged: () -> Unit, toast: (String) -> Unit
) {
    val items = store.bookmarks.filter { it.profileId == profile.id }
    Column(Modifier.fillMaxSize()) {
        ScreenTitle("Bookmarks", "${profile.icon} ${profile.name} · ${items.size} saved")
        if (items.isEmpty()) EmptyState("🔖", "No bookmarks yet.\nTap ☆ in the toolbar to save a page.")
        else LazyColumn(
            Modifier.weight(1f).padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            items(items, key = { it.url + it.at }) { b ->
                LinkRow(b.title.ifBlank { b.url }, b.url, formatDate(b.at),
                    onOpen = { onOpen(b.url) },
                    onDelete = {
                        store.bookmarks = store.bookmarks - b; onChanged(); toast("Bookmark removed")
                    })
            }
        }
    }
}

@Composable
private fun HistoryScreen(
    store: VeilStore, profile: Profile,
    onOpen: (String) -> Unit, onChanged: () -> Unit, toast: (String) -> Unit
) {
    val items = store.history.filter { it.profileId == profile.id }
    var confirmClear by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) {
                ScreenTitle("History", "${profile.icon} ${profile.name} · ${items.size} visits")
            }
            if (items.isNotEmpty()) TextButton(
                onClick = { confirmClear = true }, modifier = Modifier.padding(end = 12.dp)
            ) { Text("Clear", color = MaterialTheme.colorScheme.error) }
        }
        if (items.isEmpty()) EmptyState("🕘", "No history for this profile yet.")
        else LazyColumn(
            Modifier.weight(1f).padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            items(items, key = { it.url + it.at }) { h ->
                LinkRow(h.title.ifBlank { h.url }, h.url, formatDate(h.at),
                    onOpen = { onOpen(h.url) },
                    onDelete = {
                        store.history = store.history - h; onChanged(); toast("Removed from history")
                    })
            }
        }
    }
    if (confirmClear) {
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            title = { Text("Clear history?") },
            text = { Text("History for ${profile.name} will be deleted.") },
            confirmButton = {
                TextButton(onClick = {
                    store.history = store.history.filter { it.profileId != profile.id }
                    confirmClear = false; onChanged(); toast("History cleared")
                }) { Text("Clear", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmClear = false }) { Text("Cancel") } }
        )
    }
}

@Composable
private fun LinkRow(title: String, url: String, date: String, onOpen: () -> Unit, onDelete: () -> Unit) {
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
        modifier = Modifier.fillMaxWidth().clickable { onOpen() }
    ) {
        Row(
            Modifier.padding(start = 14.dp, end = 6.dp, top = 10.dp, bottom = 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(Modifier.weight(1f)) {
                Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    fontWeight = FontWeight.Medium)
                Text(url, maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 12.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(date, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Text("✕", modifier = Modifier.clip(CircleShape).clickable { onDelete() }.padding(8.dp))
        }
    }
}

@Composable
private fun EmptyState(glyph: String, text: String) {
    Box(Modifier.fillMaxSize().padding(32.dp), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(glyph, fontSize = 44.sp)
            Spacer(Modifier.height(12.dp))
            Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 14.sp)
        }
    }
}

private fun formatDate(at: Long): String =
    SimpleDateFormat("d MMM, h:mm a", Locale.getDefault()).format(Date(at))

// ---------------------------------------------------------------- Premium

@Composable
private fun PremiumScreen(store: VeilStore, onChanged: () -> Unit, toast: (String) -> Unit) {
    var token by remember { mutableStateOf("") }
    var result by remember { mutableStateOf<Pair<Boolean, String>?>(null) }
    val premium = store.isPremium()

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp)
    ) {
        ScreenTitle("Premium", "More profiles, same privacy")
        Card(
            Modifier.fillMaxWidth(),
            colors = CardDefaults.cardColors(
                containerColor = if (premium) MaterialTheme.colorScheme.primaryContainer
                else MaterialTheme.colorScheme.surfaceVariant
            )
        ) {
            Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(if (premium) "⭐ Premium active" else "Free plan",
                    fontSize = 20.sp, fontWeight = FontWeight.Bold)
                if (premium) {
                    License.email(store.licenseToken)?.let {
                        Text("Licensed to $it", fontSize = 13.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Text("Up to ${store.maxProfiles()} isolated profiles.", fontSize = 13.sp)
                } else {
                    Text("Free includes ${store.maxProfiles()} isolated profiles, tracker blocking, " +
                        "per-profile privacy controls and bookmarks.", fontSize = 13.sp)
                    Text("Premium raises the limit to 10 profiles.", fontSize = 13.sp)
                }
            }
        }
        Spacer(Modifier.height(18.dp))
        if (!premium) {
            Text("Activate license", fontWeight = FontWeight.Bold)
            Text(
                "Paste the license key you received. It is verified on this device — no account needed.",
                fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(
                value = token, onValueChange = { token = it },
                placeholder = { Text("Paste license key") },
                modifier = Modifier.fillMaxWidth(), minLines = 3
            )
            Spacer(Modifier.height(10.dp))
            Button(
                enabled = token.isNotBlank(),
                onClick = {
                    val t = token.trim()
                    if (License.verify(t)) {
                        store.licenseToken = t; onChanged(); token = ""
                        result = true to "Premium is now active. You can create up to 10 profiles."
                    } else {
                        result = false to "This license key is not valid for Veil Browser. " +
                            "Check that you pasted the whole key."
                    }
                },
                modifier = Modifier.fillMaxWidth()
            ) { Text("Activate Premium") }
        } else {
            OutlinedButton(onClick = {
                store.licenseToken = null; onChanged(); toast("License removed — back to Free")
            }) { Text("Remove license") }
        }
        Spacer(Modifier.height(24.dp))
    }

    result?.let { (ok, msg) ->
        AlertDialog(
            onDismissRequest = { result = null },
            title = { Text(if (ok) "⭐ Premium activated" else "Activation failed") },
            text = { Text(msg) },
            confirmButton = { TextButton(onClick = { result = null }) { Text("OK") } }
        )
    }
}

// ---------------------------------------------------------------- Settings

@Composable
private fun SettingsScreen(
    store: VeilStore, dark: Boolean,
    onDarkChange: (Boolean) -> Unit, onChanged: () -> Unit, toast: (String) -> Unit
) {
    val context = LocalContext.current
    val version = remember {
        try {
            context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "—"
        } catch (e: Exception) { "—" }
    }
    var confirmClear by remember { mutableStateOf(false) }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        ScreenTitle("Settings", "Veil Browser for Android")
        ToggleRow("Dark theme", "Premium dark-first look", dark) { onDarkChange(it) }
        Column(Modifier.padding(horizontal = 20.dp, vertical = 12.dp)) {
            Text("Data", fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(8.dp))
            OutlinedButton(onClick = { confirmClear = true }) {
                Text("Clear history (all profiles)")
            }
        }
        Column(Modifier.padding(horizontal = 20.dp, vertical = 12.dp)) {
            Text("About", fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(6.dp))
            Text("Veil Browser $version", fontSize = 14.sp)
            Text(
                "One browser. Multiple profiles. More control.\n" +
                    "Isolated profiles, tracker blocking (${TrackerBlocker.count} domains), " +
                    "per-profile privacy controls. ${if (store.isPremium()) "Premium" else "Free"} plan · " +
                    "${store.profiles.size}/${store.maxProfiles()} profiles.",
                fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }

    if (confirmClear) {
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            title = { Text("Clear all history?") },
            text = { Text("History for every profile will be deleted. Bookmarks stay.") },
            confirmButton = {
                TextButton(onClick = {
                    store.history = emptyList(); confirmClear = false
                    onChanged(); toast("History cleared")
                }) { Text("Clear", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmClear = false }) { Text("Cancel") } }
        )
    }
}
