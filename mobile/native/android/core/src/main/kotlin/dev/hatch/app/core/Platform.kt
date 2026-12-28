package dev.hatch.app.core

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.util.Base64
import java.util.concurrent.CancellationException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** One HTTP request the runtime makes to the Hatch instance. */
data class HttpRequest(
    val method: String,
    val url: String,
    val headers: Map<String, String> = emptyMap(),
    val body: ByteArray? = null,
    val timeoutMillis: Long = 30_000,
    /** Gives the request up before its timeout; null: only the timeout ends it. */
    val cancellation: HttpCancellation? = null,
    /**
     * The longest body [HttpTransport.send] reads; a longer one fails the
     * read. By default an App's own answers (its RPC and data): the calls
     * that expect less ask for less.
     */
    val maxBodyBytes: Long = MAX_BODY,
) {
    companion object {
        /** The longest answer any request reads unless it asks for less. */
        const val MAX_BODY = 32L * 1024 * 1024
    }
}

/**
 * Gives up the requests that carry it, once they are no longer wanted:
 * [cancel] cuts off a request in flight (its connection is closed) and makes
 * a later one fail at once, both with [CancellationException].
 *
 * `deadlineNanos` ([System.nanoTime]), when given, is when they are no longer
 * wanted anyway: a request waits to connect no longer than until then, since
 * a cancel cannot cut off a connection still being made.
 */
class HttpCancellation(private val deadlineNanos: Long? = null) {
    private val lock = Any()
    private var cancelled = false
    private val actions = mutableListOf<() -> Unit>()

    val isCancelled: Boolean
        get() = synchronized(lock) { cancelled }

    /** Cancels; calling it again does nothing. */
    fun cancel() {
        val run =
            synchronized(lock) {
                if (cancelled) return
                cancelled = true
                actions.toList().also { actions.clear() }
            }
        for (action in run) action()
    }

    /**
     * How long a request may wait to connect, at most `requestedMillis`:
     * no longer than until the deadline, and 0 once it has passed.
     */
    fun connectTimeoutMillis(requestedMillis: Long, nowNanos: Long = System.nanoTime()): Long {
        val deadline = deadlineNanos ?: return requestedMillis
        val remaining = (deadline - nowNanos) / 1_000_000
        return remaining.coerceIn(0, requestedMillis)
    }

    /** Runs `action` once on [cancel], at once if it was cancelled; the returned function forgets it. */
    fun onCancel(action: () -> Unit): () -> Unit {
        synchronized(lock) {
            if (!cancelled) {
                actions.add(action)
                return { synchronized(lock) { actions.remove(action) } }
            }
        }
        action()
        return {}
    }
}

class HttpResponse(val status: Int, val headers: Map<String, String> = emptyMap(), val body: ByteArray = ByteArray(0))

/** How the runtime reaches the instance; tests use a fake. Calls block. */
interface HttpTransport {
    fun send(request: HttpRequest): HttpResponse

    /**
     * Sends `request` and hands each line of the body to `line` until it
     * returns false, the body ends or `deadlineMillis` passes; at the deadline
     * the connection is closed and the lines read so far stand. A status other
     * than 2xx returns the body whole instead, or none past the request's
     * [HttpRequest.maxBodyBytes]. A line longer than [MAX_LINE] fails the read.
     */
    fun lines(request: HttpRequest, deadlineMillis: Long, line: (String) -> Boolean): HttpResponse

    companion object {
        /** The longest line a streamed body may send (64 KiB). */
        const val MAX_LINE = 64 * 1024
    }
}

/** This transport, with every request given up by `cancellation`. */
fun HttpTransport.cancelledBy(cancellation: HttpCancellation): HttpTransport {
    val transport = this
    return object : HttpTransport {
        override fun send(request: HttpRequest): HttpResponse = transport.send(request.copy(cancellation = cancellation))

        override fun lines(request: HttpRequest, deadlineMillis: Long, line: (String) -> Boolean): HttpResponse =
            transport.lines(request.copy(cancellation = cancellation), deadlineMillis, line)
    }
}

/**
 * The instance over HttpURLConnection: no cookies, no cache, no redirects.
 * A request's [HttpCancellation] closes its connection, which ends a blocked
 * write or read at once; a cancel while the connection is still being made
 * takes effect once it is made, or when its connect timeout passes: the
 * request's timeout, cut to the cancellation's deadline if it has one.
 *
 * Whatever a cancelled request then ends with (an error, even one from
 * inside HttpURLConnection, or a body the close cut short) it fails as given
 * up.
 */
class UrlConnectionTransport : HttpTransport {
    /** Runs `use` on a connection for `request`, sent and closed again here. */
    private fun <T> connect(request: HttpRequest, use: (HttpURLConnection) -> T): T {
        val connection = URL(request.url).openConnection() as HttpURLConnection
        connection.requestMethod = request.method
        connection.instanceFollowRedirects = false
        connection.useCaches = false
        val cancellation = request.cancellation
        val connectTimeout = cancellation?.connectTimeoutMillis(request.timeoutMillis) ?: request.timeoutMillis
        connection.connectTimeout = connectTimeout.toInt()
        connection.readTimeout = request.timeoutMillis.toInt()
        for ((name, value) in request.headers) connection.setRequestProperty(name, value)
        // Closed on the watchdog's thread: the cancel may come from the main
        // thread, which must not do network I/O.
        val forget = cancellation?.onCancel { watchdog.execute { connection.disconnect() } } ?: {}
        val givenUp = { CancellationException("The request was given up.") }
        if (request.body != null) connection.doOutput = true
        try {
            if (cancellation != null) {
                if (cancellation.isCancelled) throw givenUp()
                // Past its deadline (0 would mean no connect timeout at all): a timeout, not a cancel.
                if (connectTimeout <= 0) throw SocketTimeoutException("No connection within the request's deadline.")
                connection.connect()
                // A cancel while it connected closed nothing yet.
                if (cancellation.isCancelled) throw givenUp()
            }
            request.body?.let { body -> connection.outputStream.use { it.write(body) } }
            val result = use(connection)
            // A body the close cut short can end as if it were whole.
            if (cancellation?.isCancelled == true) throw givenUp()
            return result
        } catch (error: Exception) {
            if (error !is CancellationException && cancellation?.isCancelled == true) throw givenUp().apply { initCause(error) }
            throw error
        } finally {
            forget()
            connection.disconnect()
        }
    }

    private fun headers(connection: HttpURLConnection): Map<String, String> =
        connection.headerFields.entries
            .filter { it.key != null && it.value.isNotEmpty() }
            .associate { it.key.lowercase() to it.value.joinToString(", ") }

    override fun send(request: HttpRequest): HttpResponse =
        connect(request) { connection ->
            val status = connection.responseCode
            if (status !in 200..299) return@connect HttpResponse(status, headers(connection), failureBody(connection, request))
            val stream = connection.inputStream?.let { request.body(it) }
            val limit = request.maxBodyBytes
            if (connection.contentLengthLong > limit) {
                // Its start still says what it is (a package stream's description).
                throw ResponseTooLargeException(stream?.use { input -> readPrefix(input, minOf(limit, PREFIX)) } ?: ByteArray(0))
            }
            val body = stream?.use { input -> readBody(input, limit) }
            HttpResponse(status, headers(connection), body ?: ByteArray(0))
        }

    override fun lines(request: HttpRequest, deadlineMillis: Long, line: (String) -> Boolean): HttpResponse =
        connect(request) { connection -> readLines(connection, request, deadlineMillis, line) }

    /** The whole of `input`, failing with what it read once it is longer than `limit`. */
    private fun readBody(input: java.io.InputStream, limit: Long): ByteArray {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val read = input.read(buffer)
            if (read < 0) return out.toByteArray()
            if (out.size() + read > limit) {
                out.write(buffer, 0, (limit - out.size()).toInt())
                throw ResponseTooLargeException(out.toByteArray())
            }
            out.write(buffer, 0, read)
        }
    }

    /** The first `count` bytes of `input`, or all of it if shorter (`readNBytes` needs API 33). */
    private fun readPrefix(input: java.io.InputStream, count: Long): ByteArray {
        val out = ByteArray(count.toInt())
        var filled = 0
        while (filled < out.size) {
            val read = input.read(out, filled, out.size - filled)
            if (read < 0) break
            filled += read
        }
        return out.copyOf(filled)
    }

    /**
     * The body of an answer that is not a 2xx, read up to `limit`; past it,
     * none: the status still stands, and no caller parses half a body.
     */
    private fun failureBody(connection: HttpURLConnection, request: HttpRequest): ByteArray {
        val limit = request.maxBodyBytes
        if (connection.contentLengthLong > limit) return ByteArray(0)
        val stream =
            (if (connection.responseCode >= 400) connection.errorStream else runCatching { connection.inputStream }.getOrNull())
                ?.let { request.body(it) }
                ?: return ByteArray(0)
        return try {
            stream.use { readBody(it, limit) }
        } catch (_: ResponseTooLargeException) {
            ByteArray(0)
        }
    }

    private fun readLines(
        connection: HttpURLConnection,
        request: HttpRequest,
        deadlineMillis: Long,
        line: (String) -> Boolean,
    ): HttpResponse {
        // A blocked read checks no interruption: closing the connection at the
        // deadline is what ends it (the server's heartbeats keep it alive).
        val expired = AtomicBoolean(false)
        // What the caller's handler threw is the caller's, deadline or not.
        var handlerFailure: Throwable? = null
        val deadline =
            watchdog.schedule(
                {
                    expired.set(true)
                    connection.disconnect()
                },
                deadlineMillis,
                TimeUnit.MILLISECONDS,
            )
        try {
            val status = connection.responseCode
            if (status !in 200..299) {
                return HttpResponse(status, headers(connection), failureBody(connection, request))
            }
            val headers = headers(connection)
            request.body(connection.inputStream).bufferedReader().use { reader ->
                val current = StringBuilder()
                while (true) {
                    val char = reader.read()
                    if (char < 0) break
                    if (char == '\n'.code) {
                        if (current.endsWith('\r')) current.setLength(current.length - 1)
                        val text = current.toString()
                        current.setLength(0)
                        val more =
                            try {
                                line(text)
                            } catch (failure: Throwable) {
                                handlerFailure = failure
                                throw failure
                            }
                        if (!more) break
                    } else {
                        if (current.length >= HttpTransport.MAX_LINE) throw IOException("A streamed line is too long.")
                        current.append(char.toChar())
                    }
                }
            }
            return HttpResponse(status, headers)
        } catch (error: Exception) {
            if (error === handlerFailure || error is CancellationException) throw error
            // Closing at the deadline can also fail inside HttpURLConnection.
            if (expired.get()) return HttpResponse(200)
            throw error
        } finally {
            deadline.cancel(false)
            connection.disconnect()
        }
    }

    /**
     * A body `stream` that reads no more once the request is cancelled: each
     * read checks the cancel first. Closing the connection is not enough on
     * every HttpURLConnection: the JVM's waits for the read under way (its
     * stream holds a lock while it reads) and lets a reader that reads on
     * take the stream back first, so a download that keeps coming is never
     * cut off. Android's closes the socket at once.
     */
    private fun HttpRequest.body(stream: InputStream): InputStream = cancellation?.let { CancelledReads(stream, it) } ?: stream

    private class CancelledReads(stream: InputStream, private val cancellation: HttpCancellation) : FilterInputStream(stream) {
        override fun read(): Int {
            givenUpIfCancelled()
            return super.read()
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            givenUpIfCancelled()
            return super.read(b, off, len)
        }

        override fun skip(n: Long): Long {
            givenUpIfCancelled()
            return super.skip(n)
        }

        private fun givenUpIfCancelled() {
            if (cancellation.isCancelled) throw CancellationException("The request was given up.")
        }
    }

    private companion object {
        /** What is read of an answer whose declared length is over its limit. */
        const val PREFIX = 64L * 1024

        val watchdog =
            Executors.newSingleThreadScheduledExecutor { Thread(it, "hatch-stream-deadline").apply { isDaemon = true } }
    }
}

/**
 * A failed platform request: a Connect code and the platform's own
 * (`APP_NOT_NATIVE`). [guessed]: the answer held no error of the instance's,
 * so [code] only stands for its HTTP status. A proxy in front of the
 * instance answers like that, with a 404 while the instance restarts.
 */
class PlatformException(val code: String, val publicCode: String? = null, message: String, val guessed: Boolean = false) :
    Exception(message) {
    /** The instance itself said [code]. */
    fun says(code: String): Boolean = !guessed && this.code == code
}

/** An answer longer than its request takes ([HttpRequest.maxBodyBytes]); [prefix] is what was read of it. */
class ResponseTooLargeException(val prefix: ByteArray) : IOException("The response is too large.")

/**
 * An App's package larger than [PlatformClient.MAX_PACKAGE], the most this
 * app takes: [info] names its build and digest, so that build is not
 * downloaded again ([TooLargePackages]).
 */
class PackageTooLargeException(val info: AppPackageInfo) :
    IOException("The App's package is larger than this app takes (${PlatformClient.MAX_PACKAGE / 1024 / 1024} MiB).")

/**
 * The build of an App whose package was too large ([PackageTooLargeException]),
 * kept in the App's package directory beside its cached builds: opening that
 * build again fails at once instead of downloading it again. A new build is
 * downloaded, and replaces the record with what else it prunes.
 */
object TooLargePackages {
    private const val FILE = "too-large.json"

    fun record(directory: File, info: AppPackageInfo) {
        if (!directory.isDirectory && !directory.mkdirs()) return
        runCatching {
            File(directory, FILE).writeText(Json.stringify(mapOf("build" to info.build, "sha256" to info.sha256, "size" to info.size)))
        }
    }

    /** Whether [build] is the build recorded as too large in [directory]. */
    fun refused(directory: File, build: Int?): Boolean {
        if (build == null) return false
        val record = runCatching { Json.parse(File(directory, FILE).readText()) as? Map<*, *> }.getOrNull() ?: return false
        return (record["build"] as? Number)?.toInt() == build
    }
}

/** The live deployment of an App, as `GetApp` describes it. */
data class AppDescription(
    val appId: String,
    val slug: String,
    val name: String,
    /** `native` or `web`; null without a live frontend. */
    val runtime: String?,
    val packageBuild: Int?,
    val deploymentId: String?,
    val rpcMethods: Map<String, Set<String>>,
    val hasData: Boolean,
    /** Archived Apps keep their deployment but no longer open. */
    val archived: Boolean = false,
    /** Native capabilities the App holds (`frontend.nativeGrants`). */
    val nativeGrants: NativeGrants = NativeGrants.NONE,
)

/** `AppPackage`, the first message of `GetAppPackage`. */
data class AppPackageInfo(
    val appId: String,
    val deploymentId: String,
    val version: Int,
    val build: Int,
    val nshAppId: String,
    val sha256: String,
    val size: Int,
    val keyId: String,
)

/** What packages are verified with; a trust store accepts only a revocation list newer than its own. */
data class RuntimeTrust(
    val initialized: Boolean,
    val roots: List<String>,
    val revocations: String?,
    val revocationSequence: Int,
)

/** Incremental SHA-256 (MessageDigest at runtime). */
interface PackageHasher {
    fun update(data: ByteArray)

    fun hexDigest(): String
}

/** The platform's public Connect API (`/api/rpc`) with the session's bearer. Calls block. */
class PlatformClient(
    val origin: String,
    private val credential: () -> String?,
    private val transport: HttpTransport,
) {
    class Frame(val flags: Int, val payload: ByteArray) {
        val isEnd: Boolean
            get() = flags and 0x02 != 0
    }

    companion object {
        /** The longest answer read from a call that expects a small JSON body. */
        const val MAX_SMALL_BODY = 1024L * 1024

        /** The largest App package the app takes (as the platform UI's: the platform's are a few MB). */
        const val MAX_PACKAGE = 64L * 1024 * 1024

        /** Its stream: the bytes in base64, and the frames around them. */
        const val MAX_PACKAGE_STREAM = MAX_PACKAGE / 3 * 4 + 1024 * 1024

        /**
         * The platform names every refusal of its own. A 401 or 404 without a
         * code is somebody else's (a reverse proxy's): it says neither that
         * the session ended nor that the resource is gone.
         */
        fun error(body: Map<*, *>?, status: Int): PlatformException {
            val error = body?.get("error") as? Map<*, *> ?: body ?: emptyMap<String, Any?>()
            val publicCode =
                (error["details"] as? List<*>)
                    ?.firstNotNullOfOrNull { ((it as? Map<*, *>)?.get("debug") as? Map<*, *>)?.get("code") as? String }
            val code = error["code"] as? String
            return PlatformException(
                code
                    ?: if (status == 401 || status == 404) "unavailable" else HostBridge.codeForStatus(status),
                publicCode,
                error["message"] as? String ?: "HTTP $status",
                guessed = code == null,
            )
        }

        /** Splits a Connect streaming body into its enveloped messages. */
        fun frames(body: ByteArray): List<Frame> {
            val out = mutableListOf<Frame>()
            var index = 0
            while (index < body.size) {
                if (index + 5 > body.size) {
                    throw PlatformException("internal", message = "The package stream ended inside a frame.")
                }
                val length =
                    (body[index + 1].toInt() and 0xff shl 24) or
                        (body[index + 2].toInt() and 0xff shl 16) or
                        (body[index + 3].toInt() and 0xff shl 8) or
                        (body[index + 4].toInt() and 0xff)
                val start = index + 5
                // Compared without adding, which could overflow.
                if (length < 0 || length > body.size - start) {
                    throw PlatformException("internal", message = "The package stream ended inside a frame.")
                }
                out.add(Frame(body[index].toInt() and 0xff, body.copyOfRange(start, start + length)))
                index = start + length
            }
            return out
        }

        fun envelope(payload: ByteArray): ByteArray {
            val out = ByteArray(5 + payload.size)
            out[1] = (payload.size ushr 24).toByte()
            out[2] = (payload.size ushr 16).toByte()
            out[3] = (payload.size ushr 8).toByte()
            out[4] = payload.size.toByte()
            payload.copyInto(out, 5)
            return out
        }

        private fun int(value: Any?): Int? = (value as? Number)?.toInt()

        fun packageInfo(map: Map<*, *>): AppPackageInfo? {
            return AppPackageInfo(
                appId = map["appId"] as? String ?: return null,
                deploymentId = map["deploymentId"] as? String ?: return null,
                version = int(map["version"]) ?: 0,
                build = int(map["build"]) ?: return null,
                nshAppId = map["nshAppId"] as? String ?: return null,
                sha256 = (map["sha256"] as? String ?: return null).lowercase(),
                size = int(map["size"]) ?: return null,
                keyId = map["keyId"] as? String ?: "",
            )
        }

        /** The package a `GetAppPackage` stream describes in its first frame, read from as much of it as arrived. */
        fun firstDescription(start: ByteArray): AppPackageInfo? {
            if (start.size < 5 || start[0].toInt() and 0x02 != 0) return null
            val length =
                (start[1].toInt() and 0xff shl 24) or
                    (start[2].toInt() and 0xff shl 16) or
                    (start[3].toInt() and 0xff shl 8) or
                    (start[4].toInt() and 0xff)
            if (length < 0 || length > start.size - 5) return null
            val message = runCatching { Json.parse(String(start, 5, length)) as? Map<*, *> }.getOrNull()
            return (message?.get("package") as? Map<*, *>)?.let(::packageInfo)
        }

        /** Reads a whole `GetAppPackage` stream, checked against its size and SHA-256. */
        fun readPackage(body: ByteArray, hasher: PackageHasher): Pair<AppPackageInfo, ByteArray> =
            readStream(body, hasher, ::packageInfo) { it.size to it.sha256 }

        /** Reads a whole `GetPlatformUiPackage` stream, checked against its size and SHA-256. */
        fun readPlatformUiPackage(body: ByteArray, hasher: PackageHasher): Pair<PlatformUiPackageInfo, ByteArray> =
            readStream(body, hasher, PlatformUiPackageInfo::parse) { it.size to it.sha256 }

        /**
         * Reads a package stream (`GetAppPackage`, `GetPlatformUiPackage`): one description, then the bytes in
         * order. With [expected], they must match the size and SHA-256 it names; without, the stream carries none
         * (a description alone).
         */
        fun <Info : Any> readStream(
            body: ByteArray,
            hasher: PackageHasher,
            describe: (Map<*, *>) -> Info?,
            expected: ((Info) -> Pair<Int, String>)?,
        ): Pair<Info, ByteArray> {
            var info: Info? = null
            val bytes = ByteArrayOutputStream()
            var ended = false
            for (frame in frames(body)) {
                val message = runCatching { Json.parse(String(frame.payload)) as? Map<*, *> }.getOrNull()
                if (frame.isEnd) {
                    if (message == null) throw PlatformException("internal", message = "The package stream ended wrongly.")
                    message["error"]?.let { throw error(mapOf("error" to it), 200) }
                    ended = true
                    break
                }
                val description = message?.get("package") as? Map<*, *>
                val chunk = message?.get("chunk") as? String
                when {
                    description != null -> {
                        if (info != null) throw PlatformException("internal", message = "The package stream described it twice.")
                        info = describe(description)
                            ?: throw PlatformException("internal", message = "The package stream described it wrongly.")
                    }
                    chunk != null -> {
                        if (info == null || expected == null) {
                            throw PlatformException("internal", message = "The package stream sent bytes it should not.")
                        }
                        val data = Base64.getDecoder().decode(chunk)
                        hasher.update(data)
                        bytes.write(data)
                    }
                    else -> throw PlatformException("internal", message = "The package stream sent an unknown message.")
                }
            }
            val described = info
            if (!ended || described == null) throw PlatformException("internal", message = "The package stream ended early.")
            if (expected != null) {
                val (size, sha256) = expected(described)
                if (bytes.size() != size || hasher.hexDigest() != sha256) {
                    throw PlatformException("data_loss", message = "The package does not match its size and SHA-256.")
                }
            }
            return described to bytes.toByteArray()
        }
    }

    private fun url(service: String, method: String) = "$origin/api/rpc/$service/$method"

    private fun headers(contentType: String): Map<String, String> {
        val token = credential() ?: throw PlatformException("unauthenticated", message = "Sign in to this instance again.")
        return mapOf(
            "content-type" to contentType,
            "connect-protocol-version" to "1",
            "authorization" to "Bearer $token",
        )
    }

    /** A unary call, its answer read up to [maxBodyBytes]; throws [PlatformException]. */
    fun unary(
        service: String,
        method: String,
        body: Map<String, Any?> = emptyMap(),
        maxBodyBytes: Long = MAX_SMALL_BODY,
    ): Map<*, *> {
        val response =
            transport.send(
                HttpRequest(
                    "POST",
                    url(service, method),
                    headers("application/json"),
                    Json.stringify(body).toByteArray(),
                    maxBodyBytes = maxBodyBytes,
                )
            )
        val parsed = runCatching { Json.parse(String(response.body)) as? Map<*, *> }.getOrNull()
        if (response.status !in 200..299 || parsed == null) throw error(parsed, response.status)
        return parsed
    }

    fun describeApp(id: String): AppDescription {
        val view =
            // Not a small answer: it lists every deployment of the App, which the platform keeps.
            ((unary("hatch.platform.v1.AppService", "GetApp", mapOf("id" to id), HttpRequest.MAX_BODY)["resource"] as? Map<*, *>)
                ?.get("view")
                as? Map<*, *>) ?: throw PlatformException("internal", message = "The instance described the App wrongly.")
        val frontend = view["frontend"] as? Map<*, *>
        val manifest = view["manifest"] as? Map<*, *>
        val methods = mutableMapOf<String, Set<String>>()
        for (service in (manifest?.get("api") as? Map<*, *>)?.get("services") as? List<*> ?: emptyList<Any?>()) {
            val entry = service as? Map<*, *> ?: continue
            val name = entry["name"] as? String ?: continue
            methods[name] =
                (entry["methods"] as? List<*> ?: emptyList<Any?>())
                    .mapNotNull { it as? Map<*, *> }
                    .filter { it["clientStreaming"] != true && it["serverStreaming"] != true }
                    .mapNotNull { it["name"] as? String }
                    .toSet()
        }
        return AppDescription(
            appId = view["id"] as? String ?: throw PlatformException("internal", message = "The instance described the App wrongly."),
            slug = view["slug"] as? String ?: "",
            name = view["name"] as? String ?: "",
            runtime = frontend?.get("runtime") as? String,
            packageBuild = int(frontend?.get("packageBuild")),
            deploymentId = view["currentDeploymentId"] as? String,
            rpcMethods = methods,
            hasData = (view["capabilities"] as? List<*>)?.contains("dataTable") == true,
            archived = view["status"] == "archived",
            nativeGrants = NativeGrants.parse(frontend?.get("nativeGrants")),
        )
    }

    fun runtimeTrust(): RuntimeTrust {
        val trust = unary("hatch.platform.v1.AppService", "GetAppRuntimeTrust")["trust"] as? Map<*, *>
        return RuntimeTrust(
            initialized = trust?.get("initialized") == true,
            roots = (trust?.get("roots") as? List<*>)?.mapNotNull { (it as? Map<*, *>)?.get("publicKey") as? String } ?: emptyList(),
            revocations = (trust?.get("revocations") as? Map<*, *>)?.get("signed") as? String,
            revocationSequence = int((trust?.get("revocations") as? Map<*, *>)?.get("sequence")) ?: 0,
        )
    }

    /** Minutes a hidden App keeps running (`GetDeskPreferences`). */
    fun backgroundAppMinutes(): Int? =
        int((unary("hatch.platform.v1.PreferenceService", "GetDeskPreferences")["preferences"] as? Map<*, *>)?.get("backgroundAppMinutes"))

    /** Downloads the App's live signed package and writes it, whole and verified, to `file`. */
    fun downloadPackage(appId: String, file: File, hasher: PackageHasher): AppPackageInfo {
        val response =
            try {
                transport.send(
                    HttpRequest(
                        "POST",
                        url("hatch.platform.v1.AppService", "GetAppPackage"),
                        headers("application/connect+json"),
                        envelope(Json.stringify(mapOf("id" to appId)).toByteArray()),
                        timeoutMillis = 120_000,
                        maxBodyBytes = MAX_PACKAGE_STREAM,
                    )
                )
            } catch (tooLarge: ResponseTooLargeException) {
                throw firstDescription(tooLarge.prefix)?.let(::PackageTooLargeException) ?: tooLarge
            }
        if (response.status !in 200..299) {
            throw error(runCatching { Json.parse(String(response.body)) as? Map<*, *> }.getOrNull(), response.status)
        }
        // A stream that fit may still describe more than the app takes.
        firstDescription(response.body)?.takeIf { it.size > MAX_PACKAGE }?.let { throw PackageTooLargeException(it) }
        val (info, bytes) = readPackage(response.body, hasher)
        if (info.appId != appId) throw PlatformException("internal", message = "The instance sent another App's package.")
        file.parentFile?.mkdirs()
        val partial = File(file.parentFile, "${file.name}.partial")
        try {
            partial.writeBytes(bytes)
        } catch (error: IOException) {
            partial.delete()
            throw error
        }
        if (!partial.renameTo(file)) {
            partial.delete()
            throw PlatformException("internal", message = "Could not keep the package.")
        }
        return info
    }

    private fun platformUiStream(descriptionOnly: Boolean, maxBodyBytes: Long = MAX_SMALL_BODY): ByteArray {
        val response =
            transport.send(
                HttpRequest(
                    "POST",
                    url("hatch.platform.v1.ServerService", "GetPlatformUiPackage"),
                    headers("application/connect+json"),
                    envelope(Json.stringify(mapOf("descriptionOnly" to descriptionOnly)).toByteArray()),
                    timeoutMillis = if (descriptionOnly) 30_000 else 120_000,
                    maxBodyBytes = maxBodyBytes,
                )
            )
        if (response.status !in 200..299) {
            throw error(runCatching { Json.parse(String(response.body)) as? Map<*, *> }.getOrNull(), response.status)
        }
        return response.body
    }

    /**
     * What the instance's platform UI package is now, without its bytes: what a host compares its cached copy
     * with. Throws [PlatformException] (`PLATFORM_UI_UNAVAILABLE`, `unimplemented` on an older instance).
     */
    fun describePlatformUi(): PlatformUiPackageInfo =
        readStream(platformUiStream(descriptionOnly = true), NoHasher, PlatformUiPackageInfo::parse, null).first

    /**
     * Downloads the instance's platform UI package: its description and its bytes, whole and matching its size
     * and SHA-256. Nothing else is checked yet: the caller writes the bytes to a staging file, opens it in the
     * instance's trust store, runs [PlatformUiCheck], and only then moves it into its cache
     * (`docs/platform-ui-host.md`, "Caching it").
     *
     * A package larger than `maxSize` bytes is refused, and the body is read no further than such a package's
     * stream would take (base64 in JSON frames).
     */
    fun downloadPlatformUi(hasher: PackageHasher, maxSize: Int): Pair<PlatformUiPackageInfo, ByteArray> {
        val body = platformUiStream(descriptionOnly = false, maxBodyBytes = maxSize.toLong() * 4 / 3 + 64 * 1024)
        val (info, bytes) = readPlatformUiPackage(body, hasher)
        if (info.size > maxSize) throw PlatformException("internal", message = "The package is larger than the app takes.")
        return info to bytes
    }
}
