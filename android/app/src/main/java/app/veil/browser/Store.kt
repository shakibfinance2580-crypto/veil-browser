package app.veil.browser

import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.math.BigInteger
import java.net.URLEncoder
import java.security.MessageDigest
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
            val message = parts[0].toByteArray(Charsets.US_ASCII)
            // Platform Ed25519 needs API 33+; older phones (e.g. Android 11)
            // use the pure-Kotlin RFC 8032 verifier below. Same result.
            val signatureValid = if (Build.VERSION.SDK_INT >= 33) {
                try {
                    val publicKey = KeyFactory.getInstance("Ed25519")
                        .generatePublic(X509EncodedKeySpec(keyBytes))
                    val verifier = Signature.getInstance("Ed25519")
                    verifier.initVerify(publicKey)
                    verifier.update(message)
                    verifier.verify(signatureBytes)
                } catch (_: Exception) {
                    Ed25519Pure.verify(keyBytes.copyOfRange(keyBytes.size - 32, keyBytes.size), message, signatureBytes)
                }
            } else {
                Ed25519Pure.verify(keyBytes.copyOfRange(keyBytes.size - 32, keyBytes.size), message, signatureBytes)
            }
            if (!signatureValid) return false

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

// BEGIN Ed25519Pure (extracted verbatim for standalone verification tests)
/**
 * Pure-Kotlin Ed25519 verification (RFC 8032), for Android < 13 where
 * java.security has no Ed25519. Verification only — no secret material,
 * so constant-time behaviour is not required. Extended twisted-Edwards
 * coordinates (a = -1) with BigInteger field arithmetic; SHA-512 from
 * MessageDigest (available on every Android version). Never throws.
 *
 * Checks: S < L, canonical point encodings (y < p), points on curve,
 * small-order rejection for A and R (cofactor multiplication), and the
 * cofactorless equation [S]B == R + [k]A with k = SHA512(R||A||M) mod L.
 */
internal object Ed25519Pure {

    private val P: BigInteger =
        BigInteger.ONE.shiftLeft(255).subtract(BigInteger.valueOf(19))
    private val L: BigInteger = BigInteger.ONE.shiftLeft(252)
        .add(BigInteger("27742317777372353535851937790883648493"))
    private val D: BigInteger = BigInteger.valueOf(-121665)
        .multiply(BigInteger.valueOf(121666).modInverse(P)).mod(P)
    private val I: BigInteger =
        BigInteger.TWO.modPow(P.subtract(BigInteger.ONE).shiftRight(2), P)

    /** Extended point (X, Y, Z, T) with x = X/Z, y = Y/Z, T = XY/Z. */
    private class Pt(val x: BigInteger, val y: BigInteger, val z: BigInteger, val t: BigInteger)

    private fun mod(v: BigInteger): BigInteger = v.mod(P)

    private fun add(p1: Pt, p2: Pt): Pt {
        val a = mod(p1.y.subtract(p1.x).multiply(p2.y.subtract(p2.x)))
        val b = mod(p1.y.add(p1.x).multiply(p2.y.add(p2.x)))
        val c = mod(BigInteger.TWO.multiply(D).multiply(p1.t).multiply(p2.t))
        val d = mod(BigInteger.TWO.multiply(p1.z).multiply(p2.z))
        val e = mod(b.subtract(a))
        val f = mod(d.subtract(c))
        val g = mod(d.add(c))
        val h = mod(b.add(a))
        return Pt(mod(e.multiply(f)), mod(g.multiply(h)), mod(f.multiply(g)), mod(e.multiply(h)))
    }

    private fun dbl(p1: Pt): Pt {
        val a = mod(p1.x.multiply(p1.x))
        val b = mod(p1.y.multiply(p1.y))
        val c = mod(BigInteger.TWO.multiply(p1.z).multiply(p1.z))
        val d = mod(a.negate())
        val e = mod(p1.x.add(p1.y).multiply(p1.x.add(p1.y)).subtract(a).subtract(b))
        val g = mod(d.add(b))
        val f = mod(g.subtract(c))
        val h = mod(d.subtract(b))
        return Pt(mod(e.multiply(f)), mod(g.multiply(h)), mod(f.multiply(g)), mod(e.multiply(h)))
    }

    private fun identity(): Pt = Pt(BigInteger.ZERO, BigInteger.ONE, BigInteger.ONE, BigInteger.ZERO)

    private fun scalarMul(point: Pt, scalar: BigInteger): Pt {
        var result = identity()
        var addend = point
        var k = scalar
        while (k.signum() > 0) {
            if (k.testBit(0)) result = add(result, addend)
            addend = dbl(addend)
            k = k.shiftRight(1)
        }
        return result
    }

    private fun pointsEqual(p1: Pt, p2: Pt): Boolean =
        mod(p1.x.multiply(p2.z)).equals(mod(p2.x.multiply(p1.z))) &&
            mod(p1.y.multiply(p2.z)).equals(mod(p2.y.multiply(p1.z)))

    private fun isIdentity(p1: Pt): Boolean =
        mod(p1.x).signum() == 0 && mod(p1.y.subtract(p1.z)).signum() == 0

    /** x coordinate for a given y (sign chosen by caller), or null if none. */
    private fun xRecover(y: BigInteger): BigInteger? {
        val yy = mod(y.multiply(y))
        val xx = mod(yy.subtract(BigInteger.ONE)
            .multiply(mod(D.multiply(yy).add(BigInteger.ONE)).modInverse(P)))
        var x = xx.modPow(P.add(BigInteger.valueOf(3)).shiftRight(3), P)
        if (!mod(x.multiply(x)).equals(xx)) {
            x = mod(x.multiply(I))
            if (!mod(x.multiply(x)).equals(xx)) return null
        }
        return x
    }

    private fun basePoint(): Pt {
        val by = mod(BigInteger.valueOf(4).multiply(BigInteger.valueOf(5).modInverse(P)))
        var bx = xRecover(by) ?: return identity()
        if (bx.testBit(0)) bx = P.subtract(bx) // base point x is even
        return Pt(bx, by, BigInteger.ONE, mod(bx.multiply(by)))
    }

    private fun littleEndianToBigInteger(bytes: ByteArray): BigInteger {
        var v = BigInteger.ZERO
        for (i in bytes.indices.reversed()) {
            v = v.shiftLeft(8).add(BigInteger.valueOf((bytes[i].toInt() and 0xFF).toLong()))
        }
        return v
    }

    /** Decode a 32-byte compressed point; null if non-canonical/off-curve. */
    private fun decodePoint(bytes: ByteArray): Pt? {
        if (bytes.size != 32) return null
        val signX = (bytes[31].toInt() and 0x80) != 0
        val yBytes = bytes.copyOf()
        yBytes[31] = (yBytes[31].toInt() and 0x7F).toByte()
        val y = littleEndianToBigInteger(yBytes)
        if (y >= P) return null // non-canonical encoding
        var x = xRecover(y) ?: return null
        if (x.signum() == 0 && signX) return null // RFC 8032: invalid
        if (x.testBit(0) != signX) x = P.subtract(x)
        // On-curve check: -x^2 + y^2 == 1 + d x^2 y^2 (mod p)
        val xx = mod(x.multiply(x))
        val yy = mod(y.multiply(y))
        if (!mod(yy.subtract(xx)).equals(mod(BigInteger.ONE.add(D.multiply(xx).multiply(yy))))) return null
        return Pt(x, y, BigInteger.ONE, mod(x.multiply(y)))
    }

    fun verify(publicKey: ByteArray, message: ByteArray, signature: ByteArray): Boolean {
        return try {
            if (publicKey.size != 32 || signature.size != 64) return false
            val rBytes = signature.copyOfRange(0, 32)
            val s = littleEndianToBigInteger(signature.copyOfRange(32, 64))
            if (s.signum() < 0 || s >= L) return false
            val a = decodePoint(publicKey) ?: return false
            val r = decodePoint(rBytes) ?: return false
            // Reject small-order A/R (identity after cofactor multiplication).
            if (isIdentity(scalarMul(a, BigInteger.valueOf(8)))) return false
            if (isIdentity(scalarMul(r, BigInteger.valueOf(8)))) return false
            val digest = MessageDigest.getInstance("SHA-512")
            digest.update(rBytes)
            digest.update(publicKey)
            digest.update(message)
            val k = littleEndianToBigInteger(digest.digest()).mod(L)
            val left = scalarMul(basePoint(), s)
            val right = add(r, scalarMul(a, k))
            pointsEqual(left, right)
        } catch (_: Exception) {
            false
        }
    }
}
// END Ed25519Pure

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
