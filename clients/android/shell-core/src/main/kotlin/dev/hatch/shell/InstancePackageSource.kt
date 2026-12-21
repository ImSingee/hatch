package dev.hatch.shell

import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.AppPackageInfo
import dev.hatch.app.core.HttpTransport
import dev.hatch.app.core.PackageHasher
import dev.hatch.app.core.PlatformClient
import dev.hatch.app.core.PlatformUiPackageInfo
import dev.hatch.app.core.RuntimeTrust
import dev.hatch.app.core.cancelledBy
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executor
import kotlinx.coroutines.CancellationException

/**
 * An instance's platform UI package and trust material, asked with its
 * session [token]. Each call runs on [executor] and ends at its deadline
 * however the instance trickles its answer, or when its coroutine is
 * cancelled: the request is cut off either way (`blocking`).
 */
class InstancePackageSource(
    private val origin: String,
    private val token: String,
    private val transport: HttpTransport,
    private val executor: Executor,
    private val answerMillis: Long = 30_000,
    private val downloadMillis: Long = 120_000,
) : PlatformUiSource {
    private suspend fun <T> call(timeoutMillis: Long, body: (PlatformClient) -> T): T =
        blocking(executor, timeoutMillis) { cancellation -> body(PlatformClient(origin, { token }, transport.cancelledBy(cancellation))) }

    override suspend fun describe(): PlatformUiPackageInfo = call(answerMillis) { it.describePlatformUi() }

    override suspend fun download(maxSize: Int): Pair<PlatformUiPackageInfo, ByteArray> =
        call(downloadMillis) { it.downloadPlatformUi(Sha256Hasher(), maxSize) }

    override suspend fun runtimeTrust(): RuntimeTrust = call(answerMillis) { it.runtimeTrust() }
}

/** SHA-256 over a package as it downloads. */
class Sha256Hasher : PackageHasher {
    private val digest = MessageDigest.getInstance("SHA-256")

    override fun update(data: ByteArray) {
        digest.update(data)
    }

    override fun hexDigest(): String = digest.digest().joinToString("") { "%02x".format(it) }
}

/**
 * An instance's Apps, asked with the session [token] of the engine that
 * opens them: descriptions, trust material and packages ([AppPackageSource]),
 * the user's background minutes and a web view's sign-in handoff. Each call
 * runs on [executor] and ends at its deadline or with its coroutine.
 */
class InstanceAppSource(
    private val origin: String,
    private val token: String,
    private val transport: HttpTransport,
    private val executor: Executor,
    private val answerMillis: Long = 30_000,
    private val downloadMillis: Long = 120_000,
    /** How long a download waits to connect: what removing the instance waits at most for one under way. */
    private val connectMillis: Long = 15_000,
) : AppPackageSource {
    private suspend fun <T> call(timeoutMillis: Long, body: (PlatformClient) -> T): T =
        blocking(executor, timeoutMillis) { cancellation -> body(PlatformClient(origin, { token }, transport.cancelledBy(cancellation))) }

    override suspend fun describe(appId: String): AppDescription = call(answerMillis) { it.describeApp(appId) }

    override suspend fun runtimeTrust(): RuntimeTrust = call(answerMillis) { it.runtimeTrust() }

    /** Returns only once nothing writes [file] any more, even when its caller gave up. */
    override suspend fun download(appId: String, file: File): AppPackageInfo =
        blockingToEnd(executor, downloadMillis, connectMillis) { cancellation ->
            PlatformClient(origin, { token }, transport.cancelledBy(cancellation)).downloadPackage(appId, file, Sha256Hasher())
        }

    /** `GetDeskPreferences`: how long a hidden App keeps running, null without an answer. */
    suspend fun backgroundMinutes(): Int? =
        try {
            call(answerMillis) { it.backgroundAppMinutes() }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            null
        }

    /** `AuthService.CreateHandoff`: a one-time sign-in for a web view. */
    suspend fun createHandoff(): Map<*, *> = call(answerMillis) { it.unary("hatch.platform.v1.AuthService", "CreateHandoff") }
}
