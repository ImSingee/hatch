package dev.hatch.shell

import dev.hatch.app.core.AppStorage
import dev.hatch.app.core.Json
import java.io.File
import java.io.IOException

/**
 * The key of each App's server and the port it had, kept with what the
 * account's Apps saved on this device: a sign-out deletes them. On the main
 * thread.
 */
internal class DeviceHttpKeys(
    directory: File,
    /** The Apps whose key is forgotten while the file still has it. */
    private val owed: MutableSet<String> = mutableSetOf(),
    private val write: (File, ByteArray) -> Unit = AppStorage::write,
) {
    private data class Entry(val key: String, val port: Int?)

    private val file = File(directory, FILE_NAME)
    private var kept: Map<String, Entry> = read() - owed

    /** The account's sessions ended: a sign-out may be moving its directory away, and a file written now would be the next account's. */
    private var ended = false

    fun end() {
        ended = true
    }

    /** The key of [app], if it has one. */
    fun known(app: String): String? = kept[app]?.key

    /** The key of [app], made on its first use; throws [IOException]. */
    fun key(app: String): String = known(app) ?: renew(app)

    /** Another key for [app]; throws [IOException]. */
    fun renew(app: String): String = DeviceHttp.newKey().also { change(app, Entry(it, port(app))) }

    /** The port [app] had last. */
    fun port(app: String): Int? = kept[app]?.port

    /** The next server of [app] has this port, if it can; throws [IOException]. */
    fun keep(app: String, port: Int) {
        kept[app]?.let { change(app, it.copy(port = port)) }
    }

    /** [app] has no key from now on. After an [IOException] the file still has it, until the next write. */
    fun forget(app: String) {
        if (app in kept) owed += app
        kept = kept - app
        change(app, null)
    }

    /** On disk before in memory: a key that was not kept is never given away. */
    private fun change(app: String, entry: Entry?) {
        if (ended) throw IOException("The account's sessions ended.")
        val next = if (entry == null) kept - app else kept + (app to entry)
        if (owed.isEmpty() && next == kept) return
        write(file, Json.stringify(next.mapValues { (_, it) -> mapOf("key" to it.key, "port" to it.port) }).toByteArray())
        kept = next
        owed.clear()
    }

    /** One that cannot be read only costs the links given away. */
    private fun read(): Map<String, Entry> {
        val document = runCatching { Json.parse(file.readText()) as? Map<*, *> }.getOrNull().orEmpty()
        return document.entries.mapNotNull { (app, entry) ->
            val key = (entry as? Map<*, *>)?.get("key") as? String
            if (app is String && key != null) app to Entry(key, (entry["port"] as? Number)?.toInt()) else null
        }.toMap()
    }

    companion object {
        /** Its name in the account's directory. No App has it: an App id has no dot. */
        const val FILE_NAME = "device-http.json"
    }
}
