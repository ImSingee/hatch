package dev.hatch.shell

import dev.hatch.app.core.AppScope
import dev.hatch.app.core.AppStorage
import dev.hatch.app.core.Json
import java.io.File
import java.io.IOException
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * Where each App's last queue stopped (`status().last`, `docs/media.md`):
 * `media.json` in the account's directory of what its Apps save
 * ([AppStorage]), under [apps], every instance's. What is asked for is done
 * in that order: nothing is written once a sign-out's [forget] returned.
 */
class MediaPlaces(
    private val apps: File,
    private val scope: CoroutineScope,
    private val io: CoroutineContext = Dispatchers.IO,
    private val failed: (Exception) -> Unit = {},
) {
    data class Place(val itemId: String, val seconds: Double, val at: Long) {
        val json: Map<String, Any?>
            get() = mapOf("itemId" to itemId, "seconds" to seconds, "at" to at)
    }

    /** Lets them pass in the order they came. */
    private val turn = Mutex()

    private fun instance(origin: String) = File(apps, InstanceKeys.of(origin))

    private fun file(account: DeviceAccount) = File(AppStorage.accountDirectory(instance(account.origin), AppStorage.accountKey(account.user)), FILE)

    suspend fun read(account: DeviceAccount, appId: String): Place? = turn.withLock { withContext(io) { read(file(account))[appId] } }

    /** Null [place]: nothing of the App stays. */
    fun write(account: DeviceAccount, appId: String, place: Place?) {
        // At once as far as its turn, so that turns are in the order of the calls.
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            turn.withLock {
                withContext(io) {
                    val file = file(account)
                    val kept = read(file)
                    val next = if (place == null) kept - appId else kept + (appId to place)
                    if (next == kept) return@withContext
                    try {
                        AlarmFiles.replace(file, Json.stringify(next.mapValues { it.value.json }))
                    } catch (error: IOException) {
                        failed(error)
                    }
                }
            }
        }
    }

    /** What the Apps of every account on [origin] but [except] left goes. */
    suspend fun forget(origin: String, except: String?) = turn.withLock {
        withContext(io) {
            val kept = except?.let(AppStorage::accountKey)
            for (account in File(instance(origin), "accounts").listFiles(File::isDirectory).orEmpty()) {
                val file = File(account, FILE)
                if (account.name != kept && file.exists() && !file.delete()) failed(IOException("Could not delete $file."))
            }
        }
    }

    /** Nothing of a file that is damaged. */
    private fun read(file: File): Map<String, Place> {
        val all = runCatching { Json.parse(file.readText()) as? Map<*, *> }.getOrNull() ?: return emptyMap()
        return buildMap {
            for ((app, value) in all) {
                val place = value as? Map<*, *> ?: continue
                put(
                    (app as? String)?.takeIf(AppScope::isAppId) ?: continue,
                    Place(
                        place["itemId"] as? String ?: continue,
                        (place["seconds"] as? Number)?.toDouble() ?: continue,
                        (place["at"] as? Number)?.toLong() ?: continue,
                    ),
                )
            }
        }
    }

    private companion object {
        const val FILE = "media.json"
    }
}
