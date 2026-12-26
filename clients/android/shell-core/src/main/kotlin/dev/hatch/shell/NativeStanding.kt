package dev.hatch.shell

import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.NativeConsentEntry
import dev.hatch.app.core.NativeConsentStore
import dev.hatch.app.core.PlatformException
import java.io.IOException
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext

/**
 * What the user of this device allows the Apps of the signed-in accounts
 * (`docs/app-native-runtime.md`, "Device consent"), and whether an App
 * still may have it: the end of its grant, or of the App, ends the consent
 * and what the App kept on the device by it. No push says so, so the
 * instance is asked ([check]). On the main thread.
 */
class NativeStanding(
    /** The account's consents, in the directory of what its Apps save. */
    private val store: (DeviceAccount) -> NativeConsentStore,
    private val session: (origin: String) -> Pair<String, HostUser>?,
    private val describe: suspend (origin: String, token: String, appId: String) -> AppDescription,
    /** The Apps that keep something on the device by a consent. */
    private val holders: suspend (DeviceAccount) -> Set<String>,
    /** The App may not use the capability any more: what it kept by it goes. */
    private val withdrawn: suspend (DeviceAccount, appId: String, capability: String) -> Unit,
    /** The App as the instance describes it now. */
    private val described: suspend (DeviceAccount, AppDescription) -> Unit,
    /** The instance refused the session's token. */
    private val refused: (origin: String, token: String) -> Unit,
    /** Every sensitive capability this shell offers. */
    private val capabilities: Set<String>,
    private val io: CoroutineContext = Dispatchers.IO,
    private val failed: (Exception) -> Unit = {},
    /** Whether this app is for the App at all: the one made for one App may hold what an earlier build, for another, left. */
    private val own: (origin: String, appId: String) -> Boolean = { _, _ -> true },
) {
    /** What the account's user allows the Apps on this device now. Throws [IOException] when that cannot be read: it is not nothing. */
    suspend fun consents(account: DeviceAccount): List<NativeConsentEntry> = kept(account).filter { own(account.origin, it.appId) }

    private suspend fun kept(account: DeviceAccount) = withContext(io) { store(account).entries() }

    /**
     * The user took the consent back, or it ended; false when that could not
     * be written, so the App may still use it. Goes on to its end when the
     * caller is cancelled: an App that closes says what it learned as it opened.
     */
    suspend fun withdraw(account: DeviceAccount, appId: String, capability: String): Boolean =
        withContext(NonCancellable) {
            val written =
                try {
                    withContext(io) { store(account).revoke(appId, capability) }
                    true
                } catch (error: IOException) {
                    // The App is asked for again only once this is written; what it kept goes all the same.
                    failed(error)
                    false
                }
            withdrawn(account, appId, capability)
            written
        }

    /** Learned of the App, as it opened say. */
    suspend fun learned(account: DeviceAccount, app: AppDescription) {
        val held = if (app.archived || app.runtime != "native") emptySet() else app.nativeGrants.ids.toSet()
        for (capability in capabilities - held) withdraw(account, app.appId, capability)
        described(account, app)
    }

    /** Asks the instance about every App with a consent or something kept by one. Only a definite answer takes anything away. */
    suspend fun check(origin: String) {
        val (token, user) = session(origin) ?: return
        val account = DeviceAccount(origin, user.id)
        val consented =
            try {
                kept(account)
            } catch (error: IOException) {
                failed(error)
                emptyList()
            }
        val (apps, others) = (holders(account) + consented.map { it.appId }).partition { own(origin, it) }
        for (appId in others) capabilities.forEach { withdraw(account, appId, it) }
        for (appId in apps) {
            val app =
                try {
                    describe(origin, token, appId)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    if (error !is PlatformException) return failed(error)
                    if (error.says("unauthenticated")) return refused(origin, token)
                    if (!error.says("not_found")) {
                        failed(error)
                        continue
                    }
                    null
                }
            // Signed out, or in as another, meanwhile.
            if (session(origin)?.first != token) return
            if (app == null) capabilities.forEach { withdraw(account, appId, it) } else if (app.appId == appId) learned(account, app)
        }
    }
}
