package dev.hatch.shell

import dev.hatch.app.core.HttpRequest
import dev.hatch.app.core.HttpResponse
import dev.hatch.app.core.Json
import dev.hatch.app.core.PackageHasher
import dev.hatch.app.core.PlatformClient
import dev.hatch.app.core.PlatformUiPackageInfo
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/**
 * What the host asks an instance itself, outside the platform UI: whether an
 * address is a Hatch instance, the native sign-in (Better Auth's device
 * login, RFC 8628), who a session is, which host contract the instance's
 * platform UI needs, and revoking a session (`docs/platform-ui-host.md`,
 * "The instance picker"). The transport follows no redirect, so a 3xx is an
 * answer it cannot use.
 */
class InstanceClient(private val http: Http) {
    enum class Probe { Ok, Unreachable, NotHatch }

    data class DeviceCode(
        val deviceCode: String,
        val userCode: String,
        val verificationUrl: String,
        /** Seconds, at most 30 minutes. */
        val expiresIn: Int,
        /** Seconds between polls, 1 to 60. */
        val interval: Int,
    )

    sealed class DeviceCodeAnswer {
        data class Code(val code: DeviceCode) : DeviceCodeAnswer()

        data object Unreachable : DeviceCodeAnswer()

        /** It answered that it cannot serve now (a 5xx, too many requests): no word on whether it knows this app. */
        data object Unavailable : DeviceCodeAnswer()

        data object Refused : DeviceCodeAnswer()
    }

    sealed class Poll {
        data object Pending : Poll()

        data object SlowDown : Poll()

        /** No usable answer (the network, a 5xx, a success it cannot read): ask again at the next interval. */
        data object Unavailable : Poll()

        data class Approved(val token: String) : Poll()

        data object Denied : Poll()

        data object Expired : Poll()

        data object Failed : Poll()
    }

    /** Who a session token is, as the instance says now. */
    sealed class SessionCheck {
        data class User(val user: HostUser) : SessionCheck()

        /**
         * HTTP 401 with Connect's `unauthenticated`: the session ended. A
         * 401 without it is not the instance's (a reverse proxy's).
         */
        data object Refused : SessionCheck()

        /** No answer, or one that says nothing about the session. */
        data object Unknown : SessionCheck()
    }

    private fun rpc(origin: String, method: String) = "$origin/api/rpc/hatch.platform.v1.$method"

    private fun obj(response: HttpResponse): Map<*, *>? =
        runCatching { Json.parse(String(response.body)) as? Map<*, *> }.getOrNull()

    /** The answer, or null for none (the network, a timeout); a cancelled caller stops here. */
    private suspend fun send(request: HttpRequest): HttpResponse? =
        try {
            http.send(request)
        } catch (error: Exception) {
            currentCoroutineContext().ensureActive()
            null
        }

    private fun post(url: String, headers: Map<String, String>, body: Any?, timeout: Long = REQUEST_TIMEOUT) =
        HttpRequest(
            "POST",
            url,
            headers,
            Json.stringify(body).toByteArray(),
            timeoutMillis = timeout,
            maxBodyBytes = PlatformClient.MAX_SMALL_BODY,
        )

    /** An anonymous `AuthService.GetStatus` must be refused with HTTP 401 and Connect's `unauthenticated`. */
    suspend fun probe(origin: String): Probe {
        val response = send(post(rpc(origin, "AuthService/GetStatus"), CONNECT_JSON, emptyMap<String, Any?>()))
            ?: return Probe.Unreachable
        return if (response.status == 401 && obj(response)?.get("code") == "unauthenticated") Probe.Ok else Probe.NotHatch
    }

    suspend fun requestDeviceCode(origin: String): DeviceCodeAnswer {
        val response =
            send(post("$origin/api/auth/device/code", JSON, mapOf("client_id" to DEVICE_CLIENT)))
                ?: return DeviceCodeAnswer.Unreachable
        if (response.status >= 500 || response.status == 429) return DeviceCodeAnswer.Unavailable
        val body = obj(response)
        if (response.status !in 200..299 || body == null) return DeviceCodeAnswer.Refused
        val deviceCode = body["device_code"] as? String
        val userCode = body["user_code"] as? String
        val page = body["verification_uri_complete"] as? String
        val expiresIn = (body["expires_in"] as? Number)?.toDouble()
        if (deviceCode.isNullOrEmpty() || deviceCode.toByteArray().size > 8192 || userCode == null || page == null ||
            expiresIn == null || !(expiresIn > 0)
        ) {
            return DeviceCodeAnswer.Refused
        }
        val interval = (body["interval"] as? Number)?.toDouble()?.takeIf { it > 0 } ?: 5.0
        return DeviceCodeAnswer.Code(
            DeviceCode(deviceCode, userCode, page, minOf(expiresIn, 1800.0).toInt(), interval.coerceIn(1.0, 60.0).toInt())
        )
    }

    /** Asks once whether the user approved the device login. Only the grant's own answers end a sign-in. */
    suspend fun poll(origin: String, deviceCode: String): Poll {
        val response =
            send(
                post(
                    "$origin/api/auth/device/token",
                    JSON,
                    mapOf(
                        "client_id" to DEVICE_CLIENT,
                        "device_code" to deviceCode,
                        "grant_type" to "urn:ietf:params:oauth:grant-type:device_code",
                    ),
                )
            ) ?: return Poll.Unavailable
        // The status first: a server error or a throttle is asked again, whatever its body says.
        if (response.status >= 500) return Poll.Unavailable
        if (response.status == 429) return Poll.SlowDown
        val value = obj(response)
        // A token counts only in an answer that grants it.
        val token = value?.get("access_token") as? String
        if (response.status in 200..299 && token != null) {
            return if (SessionToken.isValid(token)) Poll.Approved(token) else Poll.Failed
        }
        when (value?.get("error")) {
            "authorization_pending" -> return Poll.Pending
            "slow_down" -> return Poll.SlowDown
            "access_denied" -> return Poll.Denied
            "expired_token" -> return Poll.Expired
        }
        // A success it cannot read is asked again; a refusal it cannot read ends the sign-in.
        return if (response.status in 200..299 && value == null) Poll.Unavailable else Poll.Failed
    }

    /** `AuthService.GetStatus` with the token: the sign-in session's user. */
    suspend fun checkSession(origin: String, token: String): SessionCheck {
        val response =
            send(post(rpc(origin, "AuthService/GetStatus"), CONNECT_JSON + bearer(token), emptyMap<String, Any?>()))
                ?: return SessionCheck.Unknown
        if (response.status == 401) {
            return if (obj(response)?.get("code") == "unauthenticated") SessionCheck.Refused else SessionCheck.Unknown
        }
        if (response.status !in 200..299) return SessionCheck.Unknown
        val user = ((obj(response)?.get("session") as? Map<*, *>)?.get("user") as? Map<*, *>) ?: return SessionCheck.Unknown
        val id = user["id"] as? String
        if (id.isNullOrEmpty() || id.length > 200) return SessionCheck.Unknown
        val name = user["name"] as? String ?: ""
        return SessionCheck.User(HostUser(id, name.take(200), user["email"] as? String))
    }

    /**
     * The host contract major of the instance's platform UI package, or null
     * when the instance serves none or does not say: the host then runs its
     * built-in copy there.
     */
    suspend fun platformUiMajor(origin: String, token: String): Int? {
        val response =
            send(
                HttpRequest(
                    "POST",
                    rpc(origin, "ServerService/GetPlatformUiPackage"),
                    mapOf("content-type" to "application/connect+json", "connect-protocol-version" to "1") + bearer(token),
                    PlatformClient.envelope(Json.stringify(mapOf("descriptionOnly" to true)).toByteArray()),
                    timeoutMillis = REQUEST_TIMEOUT,
                    maxBodyBytes = PlatformClient.MAX_SMALL_BODY,
                )
            ) ?: return null
        if (response.status !in 200..299) return null
        return runCatching {
                PlatformClient.readStream(response.body, NoBytes, PlatformUiPackageInfo::parse, null).first.hostApiMajor
            }
            .getOrNull()
    }

    /**
     * The user's theme on an instance: as NSH draws it ([nsh], its
     * `cssVars`), and whether its background is dark ([isDark]): what the
     * system draws over the app, its bars, is light then.
     */
    class Theme(val nsh: Map<String, Any?>, val isDark: Boolean)

    /** The user's theme, the instance's `/api/theme/native` read with the token; null without a usable answer. */
    suspend fun theme(origin: String, token: String): Theme? {
        val response =
            send(
                HttpRequest(
                    "GET",
                    "$origin/api/theme/native",
                    bearer(token),
                    null,
                    timeoutMillis = REQUEST_TIMEOUT,
                    maxBodyBytes = PlatformClient.MAX_SMALL_BODY,
                )
            )
                ?: return null
        if (response.status !in 200..299) return null
        val answer = obj(response) ?: return null
        val theme = answer["theme"] as? Map<*, *> ?: return null
        if ((theme["cssVars"] as? Map<*, *>)?.get("light") !is Map<*, *>) return null
        @Suppress("UNCHECKED_CAST")
        return Theme(theme as Map<String, Any?>, isDark = answer["appearance"] == "dark")
    }

    /** Revokes a session on the instance; whether the instance took it (a 401: it was gone already). */
    suspend fun revoke(origin: String, token: String, timeout: Long = REQUEST_TIMEOUT): Boolean {
        val response =
            send(
                post(
                    "$origin/api/auth/sign-out",
                    bearer(token) + mapOf("content-type" to "application/json", "origin" to origin),
                    emptyMap<String, Any?>(),
                    timeout,
                )
            ) ?: return false
        return response.status in 200..299 || response.status == 401
    }

    /** A description-only stream carries no bytes to hash. */
    private object NoBytes : PackageHasher {
        override fun update(data: ByteArray) = Unit

        override fun hexDigest() = ""
    }

    companion object {
        /** The device client the phone signs in as (`src/auth/device-clients.ts`). */
        const val DEVICE_CLIENT = "hatch-mobile"

        /** Each request's own limit. */
        const val REQUEST_TIMEOUT = 15_000L

        private val JSON = mapOf("content-type" to "application/json")
        private val CONNECT_JSON = mapOf("content-type" to "application/json", "connect-protocol-version" to "1")

        private fun bearer(token: String) = mapOf("authorization" to "Bearer $token")
    }
}
