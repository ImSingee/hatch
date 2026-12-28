package dev.hatch.app.core

import java.net.URI
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.util.Base64
import org.json.JSONObject

/** What the user may pick. */
data class DevicePick(
    /** The photo library, instead of the files. */
    val photos: Boolean,
    /** `text/csv`, an image type with a star, or `.csv`; none is any file. For photos, images and maybe videos. */
    val types: List<String>,
    val multiple: Boolean,
)

/** Why a call of `device` came to nothing: its envelope's code and message. */
class DeviceRefusal(val code: String, override val message: String) : Exception(message) {
    val envelope: Map<String, Any?>
        get() = HostBridge.refuse(code, message)
}

/** Does the calls of `device` for one App session: answers with an envelope, and blocks until then. */
fun interface DeviceCallHandler {
    fun call(call: DeviceCall): Map<String, Any?>
}

/**
 * A checked call of `device` in `@hatch/app/native`
 * (`docs/app-native-runtime.md`, "Files, links, the clipboard and sharing").
 */
sealed interface DeviceCall {
    data class Pick(val pick: DevicePick) : DeviceCall

    data class Read(val id: String) : DeviceCall

    data class Upload(val transfer: String, val id: String, val path: String, val method: String) : DeviceCall

    /** A file of the App's webhook at [path]. */
    data class SaveFrom(val transfer: String, val path: String, val name: String?) : DeviceCall

    /** What the App made; [type] is its media type as the App wrote it, empty when it gave none. */
    class SaveContent(val transfer: String, val content: ByteArray, val name: String, val type: String = "") : DeviceCall

    data class Cancel(val transfer: String) : DeviceCall

    data class Release(val ids: List<String>) : DeviceCall

    data class Open(val url: String) : DeviceCall

    data class Copy(val text: String) : DeviceCall

    /** A text, a link or both. */
    data class Share(val text: String?, val url: String?) : DeviceCall

    /** A file the user picked. */
    data class SharePicked(val transfer: String, val id: String) : DeviceCall

    /** A file of the App's webhook at [path]. */
    data class ShareFrom(val transfer: String, val path: String, val name: String?) : DeviceCall

    /** What the App made, as in [SaveContent]. */
    class ShareContent(val transfer: String, val content: ByteArray, val name: String, val type: String = "") : DeviceCall

    companion object {
        /** The most a file the App reads or makes itself may hold. */
        const val MAX_CONTENT = 8 * 1024 * 1024
        internal const val MAX_TYPES = 20

        /** In UTF-16 units. */
        const val MAX_TEXT = 262_144
        internal const val MAX_ID = 64
        private const val MAX_NAME = 1024
        internal const val MAX_LINK = 8192

        private val TYPE = Regex("\\.[A-Za-z0-9][\\w.+-]{0,30}|[\\w.+-]{1,60}/(\\*|[\\w.+-]{1,80})")

        /** Checks call [name], one of [HostCalls.deviceNames]; throws a [DeviceRefusal] for one that is not made. */
        internal fun plan(name: String, input: Map<*, *>): DeviceCall {
            fun invalid(shape: String) = DeviceRefusal("invalid_argument", "$name needs $shape.")
            // Absent and null are the same.
            fun given(key: String): Any? = input[key].takeIf { it != JSONObject.NULL }
            fun text(key: String, shape: String): String = given(key) as? String ?: throw invalid(shape)
            fun flag(key: String, shape: String): Boolean = given(key)?.let { it as? Boolean ?: throw invalid(shape) } ?: false
            fun transfer(shape: String): String =
                text("transfer", shape).also { if (it.toByteArray().size !in 1..MAX_ID) throw invalid(shape) }
            // A file of the backend, or of the App's making.
            fun outgoing(shape: String, backend: (String, String?) -> DeviceCall, made: (ByteArray, String, String) -> DeviceCall): DeviceCall {
                val file = if (given("name") == null) null else text("name", shape)
                if (file != null && file.toByteArray().size !in 1..MAX_NAME) throw invalid(shape)
                val type = if (given("type") == null) "" else text("type", shape)
                if (given("path") != null) {
                    if (given("content") != null) throw invalid(shape)
                    return backend(text("path", shape), file)
                }
                val content = text("content", shape)
                val tooLarge = DeviceRefusal("too_large", "An App hands over at most 8 MiB.")
                // Base64 has four signs for three bytes; what is far too long is not decoded at all.
                if (content.length / 4 * 3 > MAX_CONTENT + 2) throw tooLarge
                val bytes =
                    try {
                        Base64.getDecoder().decode(content)
                    } catch (_: IllegalArgumentException) {
                        throw invalid("content as base64")
                    }
                if (bytes.size > MAX_CONTENT) throw tooLarge
                return made(bytes, file ?: throw invalid(shape), type)
            }
            return when (name) {
                "hatch.files.pick" -> {
                    val shape = "{ source, types?, videos?, multiple? }, at most $MAX_TYPES types such as text/csv, image/* or .csv"
                    val source = text("source", shape)
                    val types =
                        given("types")?.let { list ->
                            (list as? List<*>)?.takeIf { it.size <= MAX_TYPES }?.map { type ->
                                (type as? String)?.takeIf(TYPE::matches) ?: throw invalid(shape)
                            } ?: throw invalid(shape)
                        }
                    val videos = flag("videos", shape)
                    val multiple = flag("multiple", shape)
                    when (source) {
                        "files" -> Pick(DevicePick(false, types.orEmpty(), multiple))
                        "photos" -> Pick(DevicePick(true, listOf("image/*") + if (videos) listOf("video/*") else emptyList(), multiple))
                        else -> throw invalid(shape)
                    }
                }
                "hatch.files.read" -> Read(text("id", "{ id }"))
                "hatch.files.upload" -> {
                    val shape = "{ transfer, id, path, method }"
                    val method = text("method", shape)
                    if (method != "POST" && method != "PUT") throw invalid(shape)
                    Upload(transfer(shape), text("id", shape), text("path", shape), method)
                }
                "hatch.files.save" -> {
                    val shape = "{ transfer, path, name? } or { transfer, name, type?, content }"
                    val id = transfer(shape)
                    outgoing(shape, { path, file -> SaveFrom(id, path, file) }, { content, file, type -> SaveContent(id, content, file, type) })
                }
                "hatch.files.cancel" -> Cancel(transfer("{ transfer }"))
                "hatch.files.release" ->
                    Release((given("ids") as? List<*> ?: throw invalid("{ ids }")).filterIsInstance<String>())
                "hatch.links.open" -> {
                    val url = text("url", "{ url }")
                    if (!isLink(url)) throw DeviceRefusal("not_allowed", "An App opens http(s), mailto and tel links only.")
                    Open(url)
                }
                "hatch.clipboard.write" -> {
                    val text = text("text", "{ text }")
                    if (text.length > MAX_TEXT) {
                        throw DeviceRefusal("too_large", "At most $MAX_TEXT characters go on the clipboard.")
                    }
                    Copy(text)
                }
                "hatch.share.open" -> {
                    val shape = "{ text?, url? }, { transfer, id }, { transfer, path, name? } or { transfer, name, type?, content }"
                    val isWords = given("text") != null || given("url") != null
                    val isPicked = given("id") != null
                    val isFile = given("path") != null || given("content") != null
                    if (listOf(isWords, isPicked, isFile).count { it } != 1) throw invalid(shape)
                    if (isPicked) return SharePicked(transfer(shape), text("id", shape))
                    if (isFile) {
                        val id = transfer(shape)
                        return outgoing(shape, { path, file -> ShareFrom(id, path, file) }, { content, file, type -> ShareContent(id, content, file, type) })
                    }
                    val words = if (given("text") == null) null else text("text", shape)
                    val url = if (given("url") == null) null else text("url", shape)
                    if (words == "") throw invalid(shape)
                    if (words.orEmpty().length > MAX_TEXT) throw DeviceRefusal("too_large", "At most $MAX_TEXT characters are shared.")
                    if (url != null && !(isLink(url) && url.startsWith("http", ignoreCase = true))) {
                        throw DeviceRefusal("not_allowed", "An App shares http(s) links only.")
                    }
                    Share(words, url)
                }
                else -> throw DeviceRefusal("unimplemented", "$name is not a host function.")
            }
        }

        /**
         * Whether an App may have the system open [url]: `http(s)` with a host
         * and no name or password before it, `mailto` and `tel`.
         * `clients/phone-core/fixtures/device/links.json` holds every client to it.
         */
        internal fun isLink(url: String): Boolean {
            if (url.length > MAX_LINK || url.any { it !in '!'..'~' }) return false
            val rest = url.substringAfter(':', "")
            return when (url.substringBefore(':').lowercase()) {
                "mailto", "tel" -> rest.isNotEmpty()
                "http", "https" -> {
                    val host = rest.removePrefix("//").takeWhile { it !in "/?#" }
                    rest.startsWith("//") && '@' !in host && '\\' !in host && hasHost(url)
                }
                else -> false
            }
        }

        /** Only what stands before the path is read: a browser takes more signs after it than [URI] does. */
        private fun hasHost(url: String): Boolean {
            val start = url.indexOf("//") + 2
            val end = url.indexOfAny(charArrayOf('/', '?', '#'), start).let { if (it < 0) url.length else it }
            return runCatching { URI(url.substring(0, end).lowercase()).parseServerAuthority() }.getOrNull()?.let {
                !it.host.isNullOrEmpty() && it.port <= 65535
            } ?: false
        }
    }
}

/**
 * Where a file of an App may go and come from: the App's own webhook, and
 * nowhere else, as the session's token goes with it. The rules are those of
 * `docs/media.md` ("Where the token goes") for an upload, and
 * `clients/phone-core/fixtures/media/addresses.json` holds every client to them.
 */
object WebhookAddress {
    private val ESCAPE = Regex("%[0-9A-Fa-f]{2}")

    /**
     * The address of [path] in the webhook of App [appId] on [origin]; null
     * when it is none. A path that passes is the address as it stands: it
     * holds nothing `URL` or a server would read another way.
     */
    fun of(origin: String, appId: String, path: String): String? =
        if (AppScope.isAppId(appId) && isStrict(path) && isClean(path.substringBefore('?'))) "$origin/api/app/$appId/hook$path" else null

    /**
     * Printable ASCII without the signs an address may not hold as they are,
     * every `%` an escape and none of a control character.
     */
    private fun isStrict(text: String): Boolean =
        text.all { it in '!'..'~' && it !in "\"<>\\^`{|}#" } &&
            text.indices.all { at ->
                text[at] != '%' ||
                    (ESCAPE.matchesAt(text, at) && text.substring(at + 1, at + 3).toInt(16).let { it >= 0x20 && it != 0x7f })
            }

    /**
     * A path that begins with `/` and whose segments stay what they are
     * however often they are decoded: none is `.` or `..`, holds a slash, is
     * not UTF-8 or is empty, but for the last.
     */
    private fun isClean(path: String): Boolean {
        if (!path.startsWith("/")) return false
        val segments = path.substring(1).split('/')
        return segments.withIndex().all { (index, segment) -> if (segment.isEmpty()) index == segments.lastIndex else staysItself(segment) }
    }

    private fun staysItself(segment: String): Boolean {
        var bytes = segment.toByteArray()
        while (true) {
            // Bytes that are no text are read in more than one way.
            val text =
                try {
                    Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString()
                } catch (_: CharacterCodingException) {
                    return false
                }
            if (text == "." || text == ".." || '/' in text || '\\' in text) return false
            val next = decoded(bytes)
            if (next.size == bytes.size) return true
            bytes = next
        }
    }

    /** Decodes every escape once; a `%` that begins none stays. */
    private fun decoded(bytes: ByteArray): ByteArray {
        val latin = String(bytes, Charsets.ISO_8859_1)
        return ESCAPE.replace(latin) { it.value.substring(1).toInt(16).toChar().toString() }.toByteArray(Charsets.ISO_8859_1)
    }
}
