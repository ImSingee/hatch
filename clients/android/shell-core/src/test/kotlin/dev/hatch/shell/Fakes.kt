package dev.hatch.shell

import dev.hatch.app.core.HttpRequest
import dev.hatch.app.core.HttpResponse
import dev.hatch.app.core.Json
import java.io.IOException
import java.net.URI
import kotlinx.coroutines.yield

/** An instance played by a function: every request the host sends, and the answer it gets. `null` plays no answer. */
class FakeHttp(var answer: (HttpRequest) -> HttpResponse?) : Http {
    val requests = mutableListOf<HttpRequest>()

    /** Holds a request until the test lets the instance answer it. */
    var hold: suspend (HttpRequest) -> Unit = {}

    fun paths(): List<String> = requests.map { URI(it.url).path }

    override suspend fun send(request: HttpRequest): HttpResponse {
        requests.add(request)
        yield()
        hold(request)
        return answer(request) ?: throw IOException("The network is down.")
    }
}

fun json(status: Int, value: Any?): HttpResponse = HttpResponse(status, emptyMap(), Json.stringify(value).toByteArray())

fun body(request: HttpRequest): Map<*, *> =
    request.body?.let { runCatching { Json.parse(String(it)) as? Map<*, *> }.getOrNull() } ?: emptyMap<String, Any?>()

fun path(request: HttpRequest): String = URI(request.url).path

/** The Keystore and the instance list, in memory. */
class MemoryStorage : InstanceStorage {
    var records: ByteArray? = null
    val tokens = mutableMapOf<String, String>()

    val retired = mutableMapOf<String, String>()

    /** Plays a Keystore that refuses every write. */
    var refusesTokens = false

    /** Plays a Keystore that cannot read the sessions for now. */
    var unreadableTokens = false

    /** Plays a device that cannot set a session aside. */
    var refusesRetired = false

    /** Plays a list that is there but cannot be read. */
    var unreadable = false

    /** A list set aside, and a device that cannot set one aside. */
    var aside: ByteArray? = null
    var refusesSetAside = false

    override fun loadRecords(): ByteArray? {
        if (unreadable) throw IOException("The disk is busy.")
        return records
    }

    override fun setAsideRecords(): Boolean {
        if (refusesSetAside) return false
        aside = records
        records = null
        unreadable = false
        return true
    }

    /** Plays a disk that refuses to save the list. */
    var refusesRecords = false

    override fun saveRecords(data: ByteArray): Boolean {
        if (refusesRecords) return false
        records = data
        return true
    }

    override fun token(origin: String): String? = if (unreadableTokens) null else tokens[origin]

    override fun setToken(token: String?, origin: String) {
        tokens.remove(origin)
        if (!refusesTokens && token != null) tokens[origin] = token
    }

    override fun retired(origin: String): String? = retired[origin]

    override fun setRetired(token: String?, origin: String) {
        retired.remove(origin)
        if (!refusesRetired && token != null) retired[origin] = token
    }
}

/** Time that moves only when the host waits. */
class VirtualClock : HostClock {
    var time = 1_800_000_000_000L
    val waits = mutableListOf<Long>()

    override fun now(): Long = time

    override suspend fun sleep(millis: Long) {
        waits.add(millis)
        time += millis
        yield()
    }
}

class RecordingDelegate : InstanceHostDelegate {
    /** Asked as a sign-out ended: nothing else says so without an engine. */
    var onSignedOut: () -> Unit = {}

    override fun signedOut(origin: String) = onSignedOut()

    val started = mutableListOf<Role>()
    val ended = mutableListOf<Pair<String, String>>()
    val signedOut = mutableListOf<String>()
    val removed = mutableListOf<String>()

    /** What happened, in order, with the answers a test records. */
    val log = mutableListOf<String>()

    /** As the app starts an engine: once the call that asked has its answer. */
    override fun startEngine(role: Role) {
        CallScope.afterReply {
            started.add(role)
            log.add("start $role")
        }
    }

    override fun signInEnded(attemptId: String, outcome: String) {
        ended.add(attemptId to outcome)
    }

    /** Runs as the app is told a session is signed out of, with the token it could read. */
    var onWillSignOut: suspend (String?) -> Unit = {}

    override suspend fun willSignOut(origin: String, token: String?) {
        signedOut.add(origin)
        onWillSignOut(token)
    }

    /** Runs as the app deletes the instance's files. */
    var onRemoved: suspend (String) -> Unit = {}

    override suspend fun removed(origin: String) {
        onRemoved(origin)
        removed.add(origin)
    }
}

/**
 * A Hatch instance: anonymous GetStatus refused, a device login that [polls]
 * answers in turn, and no platform UI package of its own unless [uiMajor]
 * names its host contract.
 */
class PlayedInstance(val origin: String = ORIGIN) {
    val polls = ArrayDeque<HttpResponse>()
    var uiMajor: Int? = null
    var verificationUrl = "$ORIGIN/cli/authorize?user_code=ABCD-EFGH"
    val revoked = mutableListOf<String>()

    /** Runs as the instance is asked to revoke a session. */
    var onRevoke: () -> Unit = {}
    val statusFor = mutableMapOf<String, HttpResponse>()
    var theme: HttpResponse? = json(200, mapOf("appearance" to "light", "key" to "k1", "theme" to theme("#111111")))

    fun answer(request: HttpRequest): HttpResponse? {
        val auth = request.headers["authorization"]
        return when (path(request)) {
            "/api/rpc/hatch.platform.v1.AuthService/GetStatus" -> {
                if (auth == null) return json(401, mapOf("code" to "unauthenticated", "message" to "Sign in"))
                statusFor[auth.removePrefix("Bearer ")]
                    ?: json(200, mapOf("session" to mapOf("user" to mapOf("id" to "u1", "name" to "Avery", "email" to "avery@example.test"))))
            }
            "/api/auth/device/code" ->
                json(
                    200,
                    mapOf(
                        "device_code" to "dev-code",
                        "user_code" to "ABCD-EFGH",
                        "verification_uri_complete" to verificationUrl,
                        "expires_in" to 600,
                        "interval" to 5,
                    ),
                )
            "/api/auth/device/token" -> polls.removeFirstOrNull() ?: json(400, mapOf("error" to "authorization_pending"))
            "/api/rpc/hatch.platform.v1.ServerService/GetPlatformUiPackage" -> {
                val major = uiMajor ?: return json(404, mapOf("code" to "unimplemented", "message" to "no"))
                val description =
                    mapOf(
                        "package" to
                            mapOf(
                                "nshAppId" to "dev.hatch.app.platform-ui",
                                "version" to "0.1.0+hostapi.$major.0.abc",
                                "build" to 3,
                                "hostApi" to mapOf("major" to major, "minor" to 0),
                                "sha256" to "00",
                                "size" to 1,
                            )
                    )
                HttpResponse(200, emptyMap(), envelope(Json.stringify(description).toByteArray()) + envelope("{}".toByteArray(), 2))
            }
            "/api/theme/native" -> theme
            "/api/auth/sign-out" -> {
                revoked.add((auth ?: "").removePrefix("Bearer "))
                onRevoke()
                json(200, mapOf("success" to true))
            }
            else -> json(404, emptyMap<String, Any?>())
        }
    }

    companion object {
        const val ORIGIN = "https://hatch.example.test"

        fun theme(primary: String) = mapOf("cssVars" to mapOf("theme" to mapOf("radius" to "12px"), "light" to mapOf("primary" to primary)))
    }
}

/** One Connect envelope: a flag byte, a big-endian length, the message. */
fun envelope(payload: ByteArray, flags: Int = 0): ByteArray {
    val out = ByteArray(5 + payload.size)
    out[0] = flags.toByte()
    out[1] = (payload.size ushr 24).toByte()
    out[2] = (payload.size ushr 16).toByte()
    out[3] = (payload.size ushr 8).toByte()
    out[4] = payload.size.toByte()
    payload.copyInto(out, 5)
    return out
}

@Suppress("UNCHECKED_CAST")
fun Any?.obj(): Map<String, Any?> = this as Map<String, Any?>

fun Map<String, Any?>.errorCode(): String? = (this["error"] as? Map<*, *>)?.get("code") as? String
