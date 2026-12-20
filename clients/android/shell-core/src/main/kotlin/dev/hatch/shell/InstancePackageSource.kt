package dev.hatch.shell

import dev.hatch.app.core.HttpTransport
import dev.hatch.app.core.PackageHasher
import dev.hatch.app.core.PlatformClient
import dev.hatch.app.core.PlatformUiPackageInfo
import dev.hatch.app.core.RuntimeTrust
import dev.hatch.app.core.cancelledBy
import java.security.MessageDigest
import java.util.concurrent.Executor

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
