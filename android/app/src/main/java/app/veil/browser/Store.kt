package app.veil.browser

import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URLEncoder
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import java.util.UUID

data class Profile(
    val id: String,
    val name: String,
    val icon: String,
    val color: Long,
    val createdAt: Long,
    val blockTrackers: Boolean = true,
    val blockThirdPartyCookies: Boolean = true,
    val javaScript: Boolean = true,
    val userAgent: String = "",
    val httpsOnly: Boolean = false
)

data class HistoryEntry(val profileId: String, val url: String, val title: String, val at: Long)

data class Bookmark(val profileId: String, val url: String, val title: String, val at: Long)

/**
 * Single-file JSON persistence (filesDir/veil-data.json).
 * Writes are atomic-ish: serialize to a temp file, then rename over the target.
 * A corrupt/unreadable file is backed up and replaced with defaults — the app
 * must always start. save() never throws.
 */
class VeilStore(context: Context) {

    private val file = File(context.filesDir, "veil-data.json")
    private val tmpFile = File(context.filesDir, "veil-data.json.tmp")

    var profiles: List<Profile> = listOf(defaultProfile())
    var activeProfileId: String = profiles.first().id
    var history: List<HistoryEntry> = emptyList()
    var bookmarks: List<Bookmark> = emptyList()
    var licenseToken: String? = null
    var darkTheme: Boolean = true

    init {
        load()
    }

    private fun defaultProfile(): Profile = Profile(
        id = UUID.randomUUID().toString(),
        name = "Personal",
        icon = "●",
        color = 0xFF6D5DF6L,
        createdAt = System.currentTimeMillis()
    )

    private fun load() {
        try {
            if (!file.exists()) {
                save()
                return
            }
            val root = JSONObject(file.readText(Charsets.UTF_8))

            val loadedProfiles = mutableListOf<Profile>()
            val seenIds = mutableSetOf<String>()
            val pArr = root.optJSONArray("profiles") ?: JSONArray()
            for (i in 0 until pArr.length()) {
                try {
                    val o = pArr.optJSONObject(i) ?: continue
                    val id = o.optString("id").trim()
                    if (id.isEmpty() || !seenIds.add(id)) continue
                    loadedProfiles.add(
                        Profile(
                            id = id,
                            name = o.optString("name", "Profile").ifBlank { "Profile" },
                            icon = o.optString("icon", "●").ifBlank { "●" },
                            color = o.optLong("color", 0xFF6D5DF6L),
                            createdAt = o.optLong("createdAt", System.currentTimeMillis()),
                            blockTrackers = o.optBoolean("blockTrackers", true),
                            blockThirdPartyCookies = o.optBoolean("blockThirdPartyCookies", true),
                            javaScript = o.optBoolean("javaScript", true),
                            userAgent = o.optString("userAgent", ""),
                            httpsOnly = o.optBoolean("httpsOnly", false)
                        )
                    )
                } catch (_: Exception) {
                    // Skip a single malformed profile, keep the rest.
                }
            }
            if (loadedProfiles.isNotEmpty()) profiles = loadedProfiles

            val active = root.optString("activeProfileId", "")
            activeProfileId = if (profiles.any { it.id == active }) active else profiles.first().id

            history = capHistory(parseEntries(root.optJSONArray("history")) { pid, url, title, at ->
                HistoryEntry(pid, url, title, at)
            })
            bookmarks = dedupeBookmarks(parseEntries(root.optJSONArray("bookmarks")) { pid, url, title, at ->
                Bookmark(pid, url, title, at)
            })

            licenseToken = root.optString("licenseToken", "").trim().ifEmpty { null }
            darkTheme = root.optBoolean("darkTheme", true)
        } catch (_: Exception) {
            // Corrupt file: keep a backup for recovery, start from defaults.
            try {
                if (file.exists()) {
                    val backup = File(file.parentFile, "veil-data.corrupt-${System.currentTimeMillis()}.json")
                    file.copyTo(backup, overwrite = true)
                }
            } catch (_: Exception) {
                // Backup is best-effort; defaults below still apply.
            }
            profiles = listOf(defaultProfile())
            activeProfileId = profiles.first().id
            history = emptyList()
            bookmarks = emptyList()
            licenseToken = null
            darkTheme = true
            save()
        }
    }

    private fun <T> parseEntries(
        arr: JSONArray?,
        make: (profileId: String, url: String, title: String, at: Long) -> T
    ): List<T> {
        if (arr == null) return emptyList()
        val out = mutableListOf<T>()
        for (i in 0 until arr.length()) {
            try {
                val o = arr.optJSONObject(i) ?: continue
                val url = o.optString("url").trim()
                if (url.isEmpty()) continue
                out.add(
                    make(
                        o.optString("profileId", ""),
                        url,
                        o.optString("title", ""),
                        o.optLong("at", 0L)
                    )
                )
            } catch (_: Exception) {
                // Skip malformed entry.
            }
        }
        return out
    }

    /** Newest-first list; keep at most [MAX_HISTORY_PER_PROFILE] per profile. */
    private fun capHistory(list: List<HistoryEntry>): List<HistoryEntry> {
        val counts = mutableMapOf<String, Int>()
        return list.filter { e ->
            val n = (counts[e.profileId] ?: 0) + 1
            counts[e.profileId] = n
            n <= MAX_HISTORY_PER_PROFILE
        }
    }

    private fun dedupeBookmarks(list: List<Bookmark>): List<Bookmark> =
        list.distinctBy { it.profileId + "\u0000" + it.url }

    @Synchronized
    fun save() {
        try {
            if (profiles.isEmpty()) profiles = listOf(defaultProfile())
            if (profiles.none { it.id == activeProfileId }) activeProfileId = profiles.first().id
            history = capHistory(history)
            bookmarks = dedupeBookmarks(bookmarks)

            val root = JSONObject()
            root.put("version", 1)
            root.put("activeProfileId", activeProfileId)
            root.put("darkTheme", darkTheme)
            root.put("licenseToken", licenseToken ?: JSONObject.NULL)

            val pArr = JSONArray()
            for (p in profiles) {
                pArr.put(
                    JSONObject()
                        .put("id", p.id)
                        .put("name", p.name)
                        .put("icon", p.icon)
                        .put("color", p.color)
                        .put("createdAt", p.createdAt)
                        .put("blockTrackers", p.blockTrackers)
                        .put("blockThirdPartyCookies", p.blockThirdPartyCookies)
                        .put("javaScript", p.javaScript)
                        .put("userAgent", p.userAgent)
                        .put("httpsOnly", p.httpsOnly)
                )
            }
            root.put("profiles", pArr)

            val hArr = JSONArray()
            for (e in history) {
                hArr.put(
                    JSONObject()
                        .put("profileId", e.profileId)
                        .put("url", e.url)
                        .put("title", e.title)
                        .put("at", e.at)
                )
            }
            root.put("history", hArr)

            val bArr = JSONArray()
            for (b in bookmarks) {
                bArr.put(
                    JSONObject()
                        .put("profileId", b.profileId)
                        .put("url", b.url)
                        .put("title", b.title)
                        .put("at", b.at)
                )
            }
            root.put("bookmarks", bArr)

            tmpFile.outputStream().use { out ->
                out.write(root.toString().toByteArray(Charsets.UTF_8))
                out.flush()
                try {
                    out.fd.sync()
                } catch (_: Exception) {
                    // fsync is best-effort.
                }
            }
            if (!tmpFile.renameTo(file)) {
                // Some filesystems refuse rename-over; fall back to replace.
                file.delete()
                if (!tmpFile.renameTo(file)) {
                    tmpFile.copyTo(file, overwrite = true)
                    tmpFile.delete()
                }
            }
        } catch (_: Exception) {
            // Persistence must never crash the browser.
            try {
                tmpFile.delete()
            } catch (_: Exception) {
            }
        }
    }

    @Synchronized
    fun addHistory(e: HistoryEntry) {
        try {
            val url = e.url.trim()
            if (url.isEmpty() || url.equals("about:blank", ignoreCase = true)) return
            if (!url.startsWith("http://", ignoreCase = true) &&
                !url.startsWith("https://", ignoreCase = true)
            ) return
            val entry = e.copy(url = url)
            val newest = history.firstOrNull()
            history = if (newest != null && newest.profileId == entry.profileId && newest.url == entry.url) {
                // Reload / title update of the current page: refresh in place.
                listOf(entry) + history.drop(1)
            } else {
                listOf(entry) + history
            }
            history = capHistory(history)
            save()
        } catch (_: Exception) {
            // Never throw from history recording.
        }
    }

    fun isPremium(): Boolean = License.verify(licenseToken)

    fun maxProfiles(): Int = if (isPremium()) PREMIUM_MAX_PROFILES else FREE_MAX_PROFILES

    companion object {
        const val FREE_MAX_PROFILES = 2
        const val PREMIUM_MAX_PROFILES = 10
        const val MAX_HISTORY_PER_PROFILE = 1000
    }
}

/**
 * Ed25519 premium license verification — same tokens as desktop
 * (src/core/license.ts): base64url(payloadJson) + "." + base64url(signature),
 * signature over the ASCII bytes of the payload segment.
 * Only the PUBLIC key is embedded; it cannot mint licenses. Never throws.
 */
object License {

    // SPKI DER (base64) of EMBEDDED_PUBLIC_KEY_PEM from desktop license.ts.
    private const val PUBLIC_KEY_DER_B64 =
        "MCowBQYDK2VwAyEAjkD3/adGE2LW2Lo9Ya6MBgNghJuLymrsAW+3vFFS1sg="

    private const val MAX_TOKEN_LENGTH = 4096
    private const val CLOCK_SKEW_MS = 5 * 60 * 1000L
    private val B64URL_RE = Regex("^[A-Za-z0-9_-]+$")

    private data class Payload(val email: String, val tier: String, val iat: Long, val exp: Long)

    /** Decode + shape-check the payload. Does NOT verify the signature. */
    private fun parsePayload(token: String?): Payload? {
        return try {
            if (token.isNullOrBlank() || token.length > MAX_TOKEN_LENGTH) return null
            val parts = token.trim().split(".")
            if (parts.size != 2 || parts[0].isEmpty() || parts[1].isEmpty()) return null
            if (!B64URL_RE.matches(parts[0]) || !B64URL_RE.matches(parts[1])) return null
            val json = String(Base64.getUrlDecoder().decode(parts[0]), Charsets.UTF_8)
            val o = JSONObject(json)
            val email = o.optString("email", "")
            val tier = o.optString("tier", "")
            val iat = o.optLong("iat", -1L)
            val exp = o.optLong("exp", -1L)
            val jti = o.optString("jti", "")
            if (email.isEmpty() || email.length > 254 || !email.contains('@')) return null
            if (tier != "premium") return null
            if (iat < 0 || exp <= iat) return null
            if (jti.isEmpty() || jti.length > 128) return null
            Payload(email, tier, iat, exp)
        } catch (_: Exception) {
            null
        }
    }

    fun verify(token: String?): Boolean {
        return try {
            // java.security Ed25519 (KeyFactory/Signature) requires API 33+.
            // On older Android premium cannot be verified, so stay free —
            // never grant entitlement on an unverifiable token.
            if (Build.VERSION.SDK_INT < 33) return false
            if (token.isNullOrBlank() || token.length > MAX_TOKEN_LENGTH) return false
            val trimmed = token.trim()
            val parts = trimmed.split(".")
            if (parts.size != 2) return false
            val payload = parsePayload(trimmed) ?: return false

            val signatureBytes = try {
                Base64.getUrlDecoder().decode(parts[1])
            } catch (_: Exception) {
                return false
            }
            if (signatureBytes.size != 64) return false

            val keyBytes = Base64.getDecoder().decode(PUBLIC_KEY_DER_B64)
            val publicKey = KeyFactory.getInstance("Ed25519")
                .generatePublic(X509EncodedKeySpec(keyBytes))
            val verifier = Signature.getInstance("Ed25519")
            verifier.initVerify(publicKey)
            verifier.update(parts[0].toByteArray(Charsets.US_ASCII))
            if (!verifier.verify(signatureBytes)) return false

            // Only now, after signature verification, trust payload fields.
            val now = System.currentTimeMillis()
            if (payload.iat > now + CLOCK_SKEW_MS) return false
            if (payload.exp <= now) return false
            true
        } catch (_: Exception) {
            false
        }
    }

    /** Parse-only (unverified) email for display; null if malformed. */
    fun email(token: String?): String? {
        return try {
            parsePayload(token)?.email
        } catch (_: Exception) {
            null
        }
    }
}

private const val SEARCH_BASE = "https://duckduckgo.com/?q="

private fun searchUrl(query: String): String =
    SEARCH_BASE + URLEncoder.encode(query, "UTF-8").replace("+", "%20")

private fun isValidIpv4(host: String): Boolean {
    val parts = host.split(".")
    if (parts.size != 4) return false
    return parts.all { part ->
        part.isNotEmpty() && part.all { it.isDigit() } &&
            !(part.length > 1 && part.startsWith("0")) &&
            (part.toIntOrNull() ?: -1) in 0..255
    }
}

private fun isLocalHost(host: String): Boolean {
    val h = host.lowercase().removeSuffix(".")
    return h == "localhost" || h.endsWith(".localhost") || isValidIpv4(h) ||
        (h.startsWith("[") && h.endsWith("]") && h.contains(":"))
}

private fun isPlausibleDomain(host: String): Boolean {
    val h = host.lowercase().removeSuffix(".")
    if (h.length > 253 || !h.contains('.')) return false
    if (h.startsWith(".") || h.startsWith("-")) return false
    val labels = h.split(".")
    if (labels.any { it.isEmpty() || it.length > 63 }) return false
    // All-numeric dotted strings that aren't valid IPv4 are searches.
    if (labels.all { label -> label.all { it.isDigit() } }) return false
    val tld = labels.last()
    if (tld.none { it.isLetter() }) return false
    return labels.all { label ->
        !label.startsWith("-") && !label.endsWith("-") &&
            label.all { it.isLetterOrDigit() || it == '-' }
    }
}

/** Host part of an authority ("host[:port]", bracketed IPv6 kept intact), or null if malformed. */
private fun hostOf(authority: String): String? {
    val hostPort = authority.substringAfterLast('@')
    if (hostPort.isEmpty()) return null
    if (hostPort.startsWith("[")) {
        val close = hostPort.indexOf(']')
        if (close < 0) return null
        val rest = hostPort.substring(close + 1)
        if (rest.isEmpty()) return hostPort.substring(0, close + 1)
        val port = rest.removePrefix(":")
        if (!rest.startsWith(":") || port.isEmpty() || !port.all { it.isDigit() } ||
            (port.toIntOrNull() ?: -1) !in 0..65535
        ) return null
        return hostPort.substring(0, close + 1)
    }
    val colon = hostPort.lastIndexOf(':')
    if (colon >= 0) {
        val port = hostPort.substring(colon + 1)
        if (port.isEmpty() || !port.all { it.isDigit() } ||
            (port.toIntOrNull() ?: -1) !in 0..65535
        ) return null
        return hostPort.substring(0, colon)
    }
    return hostPort
}

/**
 * Turn address-bar input into a navigable URL (mirrors desktop normalizeInput):
 * explicit http(s) kept; bare domains get https://; localhost/IPs get http://;
 * dangerous/unsupported schemes (javascript:, data:, file:, …) and everything
 * else become a DuckDuckGo search. Empty input returns about:blank.
 */
fun normalizeInput(input: String): String {
    val value = input.trim()
    if (value.isEmpty()) return "about:blank"
    if (value.equals("about:blank", ignoreCase = true)) return "about:blank"
    if (value.any { it.isWhitespace() }) return searchUrl(value)

    val schemeMatch = Regex("^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$").find(value)
    if (schemeMatch != null) {
        val scheme = schemeMatch.groupValues[1].lowercase()
        val rest = schemeMatch.groupValues[2]
        if (scheme == "http" || scheme == "https") {
            val authority = rest.removePrefix("//").split('/', '?', '#')[0]
            if (authority.isEmpty() || hostOf(authority) == null) return searchUrl(value)
            return "$scheme://${rest.removePrefix("//")}"
        }
        // "localhost:3000" / "example.com:8080" — host:port, not a scheme.
        val hostPart = schemeMatch.groupValues[1]
        val portAndPath = Regex("^(\\d{1,5})([/?#].*)?$").find(rest)
        if (portAndPath != null &&
            (portAndPath.groupValues[1].toIntOrNull() ?: -1) in 0..65535 &&
            (isLocalHost(hostPart) || isPlausibleDomain(hostPart))
        ) {
            val scheme2 = if (isLocalHost(hostPart)) "http" else "https"
            return "$scheme2://$value"
        }
        // javascript:, data:, file:, mailto:, chrome:, … — never navigate.
        return searchUrl(value)
    }

    val authority = value.split('/', '?', '#')[0]
    val host = hostOf(authority) ?: return searchUrl(value)
    if (!isLocalHost(host) && !isPlausibleDomain(host)) return searchUrl(value)
    val scheme = if (isLocalHost(host)) "http" else "https"
    return "$scheme://$value"
}
