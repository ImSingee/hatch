package dev.hatch.shell

import com.google.crypto.tink.subtle.Ed25519Verify
import dev.hatch.app.core.StrictJson
import java.net.URI
import java.security.GeneralSecurityException
import java.security.MessageDigest
import java.util.Base64

/**
 * The central server this build asks for announcements
 * (`docs/central-server-protocol.md`): its URL and the public keys its
 * answers are signed with, both compiled in. None: the app asks nobody and
 * lists no `announcements` capability.
 */
class CentralServer
private constructor(
    /** `https://host[:port][/path]`, without a trailing slash. */
    val url: String,
    /** The public keys, by the id a signature names. */
    internal val keys: Map<String, ByteArray>,
) {
    /** Where [client] asks, with everything it tells the server. */
    fun announcementsAddress(client: AnnouncementClient): String {
        val query =
            listOf(
                    "client" to client.name,
                    "version" to client.version,
                    "build" to client.build,
                    "channel" to client.channel,
                    "os_version" to client.osVersion,
                )
                .joinToString("&") { (name, value) -> "$name=${parameter(value)}" }
        return "$url/v1/announcements?$query"
    }

    companion object {
        /**
         * Null for an empty or unusable [url], and without a key: there is
         * nothing to ask or nothing to believe. [keys] are base64, 32 bytes
         * each.
         */
        fun of(url: String, keys: List<String>, allowLoopbackHttp: Boolean): CentralServer? {
            val text = url.trim().trimEnd('/')
            val parts = runCatching { URI(text) }.getOrNull() ?: return null
            val host = parts.host
            if (host.isNullOrEmpty() || parts.rawUserInfo != null || parts.rawQuery != null || parts.rawFragment != null) return null
            val loopback = host.lowercase() in setOf("localhost", "127.0.0.1", "[::1]")
            if (parts.scheme != "https" && !(parts.scheme == "http" && loopback && allowLoopbackHttp)) return null
            val known = keys.mapNotNull { base64(it)?.takeIf { raw -> raw.size == Ed25519Verify.PUBLIC_KEY_LEN } }.associateBy(::keyId)
            return if (known.isEmpty()) null else CentralServer(text, known)
        }

        /** The first 8 bytes of the key's SHA-256, in hexadecimal. */
        internal fun keyId(raw: ByteArray): String =
            MessageDigest.getInstance("SHA-256").digest(raw).take(8).joinToString("") { "%02x".format(it) }

        /** At most 64 characters of `A-Z a-z 0-9 . + - _`; any other is `_`. */
        private fun parameter(value: String): String =
            value.codePoints().limit(64).toArray().joinToString("") { code ->
                when {
                    code < 0x80 && (isAlphanumeric(code.toChar()) || code.toChar() in ".-_") -> code.toChar().toString()
                    code == '+'.code -> "%2B"
                    else -> "_"
                }
            }
    }
}

/** What the app tells the central server about itself, and nothing else. */
data class AnnouncementClient(
    val name: String,
    val version: String,
    val build: String,
    val channel: String,
    val osVersion: String,
)

data class Announcement(
    val id: String,
    val critical: Boolean,
    val title: Map<String, String>,
    /** Markdown. */
    val body: Map<String, String>,
    val actions: List<Action>,
    /** Milliseconds since the epoch: it shows from [startsAt] until just before [endsAt]. */
    val startsAt: Long,
    val endsAt: Long,
) {
    data class Action(val label: Map<String, String>, val url: String)

    /** Its entry in `hatch.host.announcements.changed`. */
    val entry: Map<String, Any?>
        get() =
            mapOf(
                "id" to id,
                "severity" to if (critical) "critical" else "important",
                "title" to title,
                "body" to body,
                "actions" to actions.map { mapOf("label" to it.label, "url" to it.url) },
            )

    companion object {
        private val ID = Regex("[A-Za-z0-9._-]{1,100}")

        /** `en`, `zh-CN`: letters, then parts of letters and digits. */
        private val LANGUAGE_TAG = Regex("[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*")

        /** Null for an announcement that breaks a rule. */
        internal fun read(json: StrictJson): Announcement? {
            val id = json["id"]?.text?.takeIf { it.matches(ID) } ?: return null
            val severity = json["severity"]?.text ?: return null
            val title = words(json["title"], max = 400, oneLine = true) ?: return null
            val body = words(json["body"], max = 16_384, oneLine = false) ?: return null
            val startsAt = json["starts_at"]?.whole ?: return null
            val endsAt = json["ends_at"]?.whole ?: return null
            val actions =
                when (val entries = json["actions"]) {
                    null -> emptyList()
                    is StrictJson.Arr ->
                        entries.items
                            .mapNotNull { entry ->
                                val label = words(entry["label"], max = 120, oneLine = true) ?: return@mapNotNull null
                                val url = entry["url"]?.text?.takeIf(::isWebLink) ?: return@mapNotNull null
                                Action(label, url)
                            }
                            .take(3)
                    else -> return null
                }
            return Announcement(id, severity == "critical", title, body, actions, startsAt, endsAt)
        }

        /** Text by language tag, always with `en`. */
        private fun words(json: StrictJson?, max: Int, oneLine: Boolean): Map<String, String>? {
            val members = (json as? StrictJson.Obj)?.members ?: return null
            if (members.size !in 1..16) return null
            val out = LinkedHashMap<String, String>()
            for ((tag, value) in members) {
                val text = value.text ?: return null
                if (!tag.matches(LANGUAGE_TAG) || text.toByteArray().size !in 1..max) return null
                if (oneLine && text.any { it.code < 0x20 || it.code == 0x7f }) return null
                out[tag] = text
            }
            return out.takeIf { "en" in it }
        }

        /**
         * Whether an action may open [url]: a web page and nothing else, in
         * printable ASCII, without a user name in front of the host.
         */
        internal fun isWebLink(url: String): Boolean {
            if (url.length > 2048 || url.any { it.code !in 0x21..0x7e || it == '\\' }) return false
            val scheme = listOf("https://", "http://").firstOrNull { url.startsWith(it, ignoreCase = true) } ?: return false
            val host = url.substring(scheme.length).takeWhile { it !in "/?#" }
            return host.isNotEmpty() && '@' !in host
        }
    }
}

/** An answer of the central server that passed every check. */
data class AnnouncementPayload(
    val issuedAt: Long,
    val expiresAt: Long,
    val pollAfter: Long,
    val announcements: List<Announcement>,
) {
    /** The announcements to show at [now], in the server's order. */
    fun shown(now: Long): List<Announcement> =
        if (now >= expiresAt) {
            emptyList()
        } else {
            // The sort is stable: the server's order within a severity.
            announcements.filter { now in it.startsAt until it.endsAt }.sortedByDescending { it.critical }.take(MAX_SHOWN)
        }

    /** When [shown] next changes on its own. */
    internal fun nextChange(now: Long): Long? =
        (listOf(expiresAt) + announcements.flatMap { listOf(it.startsAt, it.endsAt) }).filter { it > now }.minOrNull()

    /** Why an answer is refused, in the order the checks run (`docs/central-server-protocol.md`, "Checks"). */
    enum class Reason(val wire: String) {
        TooLarge("too_large"),
        Malformed("malformed"),
        UnknownKey("unknown_key"),
        BadSignature("bad_signature"),
        Invalid("invalid"),
        WrongClient("wrong_client"),
        FromFuture("from_future"),
        Expired("expired"),
        Older("older"),
    }

    class Refusal(val reason: Reason) : Exception(reason.wire)

    companion object {
        /** The largest answer, in bytes. */
        const val MAX_BODY = 262_144

        /** The most announcements a client shows. */
        const val MAX_SHOWN = 8

        /** How far ahead of this device's clock an answer may be issued. */
        private const val MAX_AHEAD = 86_400_000L

        /** What a signature covers in front of the payload. */
        private val CONTEXT = "hatch.announcements.v1\n".toByteArray()

        private val KEY_ID = Regex("[0-9a-f]{16}")

        /**
         * Reads an answer for [client] at [now]; throws [Refusal]. [newest]
         * is the newest `issued_at` accepted from this server before.
         */
        fun read(body: ByteArray, client: String, server: CentralServer, now: Long, newest: Long?): AnnouncementPayload {
            if (body.size > MAX_BODY) refuse(Reason.TooLarge)
            val (bytes, signatures) = envelope(body) ?: refuse(Reason.Malformed)
            val known = signatures.mapNotNull { (id, signature) -> server.keys[id]?.let { it to signature } }
            if (known.isEmpty()) refuse(Reason.UnknownKey)
            val covered = CONTEXT + bytes
            if (known.none { (key, signature) -> verifies(key, signature, covered) }) refuse(Reason.BadSignature)

            val json = runCatching { StrictJson.read(bytes) }.getOrNull()
            if (json == null || json["v"]?.whole != 1L) refuse(Reason.Invalid)
            val named = json["client"]?.text ?: refuse(Reason.Invalid)
            val issuedAt = json["issued_at"]?.whole ?: refuse(Reason.Invalid)
            val expiresAt = json["expires_at"]?.whole ?: refuse(Reason.Invalid)
            val pollAfter = json["poll_after_s"]?.whole ?: refuse(Reason.Invalid)
            val entries = json["announcements"] as? StrictJson.Arr ?: refuse(Reason.Invalid)
            if (named != client) refuse(Reason.WrongClient)
            if (issuedAt > now + MAX_AHEAD) refuse(Reason.FromFuture)
            if (now >= expiresAt) refuse(Reason.Expired)
            if (issuedAt < (newest ?: 0)) refuse(Reason.Older)
            // One that breaks a rule is left out: the payload is signed, so
            // it is the server's mistake, and the others still matter.
            val announcements = entries.items.mapNotNull(Announcement::read).distinctBy { it.id }
            return AnnouncementPayload(issuedAt, expiresAt, pollAfter.coerceIn(60, 86_400), announcements)
        }

        private fun refuse(reason: Reason): Nothing = throw Refusal(reason)

        /** Android itself verifies Ed25519 only from API 33, so Tink does. */
        private fun verifies(key: ByteArray, signature: ByteArray, data: ByteArray): Boolean =
            try {
                Ed25519Verify(key).verify(signature, data)
                true
            } catch (_: GeneralSecurityException) {
                false
            }

        private fun envelope(body: ByteArray): Pair<ByteArray, List<Pair<String, ByteArray>>>? {
            val json = runCatching { StrictJson.read(body) }.getOrNull() ?: return null
            val payload = json["payload"]?.text?.let(::base64) ?: return null
            val list = (json["signatures"] as? StrictJson.Arr)?.items ?: return null
            if (list.size !in 1..8) return null
            val signatures =
                list.map { entry ->
                    val key = entry["key"]?.text?.takeIf { it.matches(KEY_ID) } ?: return null
                    val signature = entry["sig"]?.text?.let(::base64) ?: return null
                    if (signature.size != Ed25519Verify.SIGNATURE_LEN) return null
                    key to signature
                }
            return payload to signatures
        }
    }
}

private operator fun StrictJson.get(key: String): StrictJson? = (this as? StrictJson.Obj)?.get(key)

private val StrictJson.text: String?
    get() = (this as? StrictJson.Str)?.value

/** A number written as 1 to 15 digits. */
private val StrictJson.whole: Long?
    get() = (this as? StrictJson.Num)?.text?.takeIf { it.length <= 15 && it.all { digit -> digit in '0'..'9' } }?.toLong()

private fun isAlphanumeric(char: Char): Boolean = char in '0'..'9' || char in 'A'..'Z' || char in 'a'..'z'

/** Standard base64 with its padding, which Java's own decoder would let be missing. */
private fun base64(text: String): ByteArray? =
    if (text.length % 4 != 0) null else runCatching { Base64.getDecoder().decode(text) }.getOrNull()
