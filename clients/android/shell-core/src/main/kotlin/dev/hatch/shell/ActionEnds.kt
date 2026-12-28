package dev.hatch.shell

import dev.hatch.app.core.Json
import java.io.File
import java.io.IOException
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** What came of a run whose card the user left. */
data class ActionEnd(
    val origin: String,
    /** Whose run it was; null where nobody was signed in. */
    val user: String?,
    /** The action's title and its App's name, where they are known. */
    val title: String?,
    val app: String?,
    val text: String,
    /** When, in Unix milliseconds. */
    val at: Long,
) {
    /** "Log water · Garden"; empty where nothing is known of it. */
    val name: String
        get() = listOfNotNull(title, app).joinToString(" · ")

    val json: Map<String, Any?>
        get() = mapOf("origin" to origin, "user" to user, "title" to title, "app" to app, "text" to text, "at" to at)

    companion object {
        fun read(value: Any?): ActionEnd? {
            val map = value as? Map<*, *> ?: return null
            return ActionEnd(
                map["origin"] as? String ?: return null,
                map["user"] as? String,
                map["title"] as? String,
                map["app"] as? String,
                map["text"] as? String ?: return null,
                (map["at"] as? Number)?.toLong() ?: return null,
            )
        }
    }
}

/**
 * The [ActionEnd]s the user has not seen, where the app may not show them as
 * notifications: in [file], since the process may end before the user is
 * back. What is asked for is done in that order. On one thread.
 */
class ActionEnds(private val file: File, private val io: CoroutineContext, private val failed: (Exception) -> Unit) {
    private val turn = Mutex()
    private var read = false
    private val mutableKept = MutableStateFlow<List<ActionEnd>>(emptyList())

    /** The oldest first; empty until something was asked for here. */
    val kept: StateFlow<List<ActionEnd>> = mutableKept.asStateFlow()

    /** Reads what an earlier process kept. */
    suspend fun load() = change { it }

    suspend fun add(end: ActionEnd) = change { (it + end).takeLast(MOST) }

    suspend fun seen(end: ActionEnd) = change { it - end }

    /** Nothing stays on [origin] but what [except]'s runs left. */
    suspend fun signedOut(origin: String, except: String? = null) = change { kept -> kept.filter { it.origin != origin || it.user != null && it.user == except } }

    private suspend fun change(change: (List<ActionEnd>) -> List<ActionEnd>) =
        turn.withLock {
            val before = if (read) kept.value else withContext(io) { (runCatching { Json.parse(file.readText()) }.getOrNull() as? List<*>).orEmpty().mapNotNull(ActionEnd::read) }
            read = true
            val after = change(before)
            mutableKept.value = after
            if (after == before) return@withLock
            try {
                withContext(io) { AlarmFiles.replace(file, Json.stringify(after.map(ActionEnd::json))) }
            } catch (error: IOException) {
                failed(error)
            }
        }

    private companion object {
        const val MOST = 20
    }
}
