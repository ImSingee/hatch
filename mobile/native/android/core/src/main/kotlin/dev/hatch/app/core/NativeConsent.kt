package dev.hatch.app.core

import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.time.Instant
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage

/**
 * The second gate of a sensitive native capability: besides the platform's
 * grant, the device's user consents, per App, on this device. The shell
 * asks before the App first uses the sensitive part (its prompt names the
 * App), keeps the answer on the device, and its settings can revoke it.
 */
object NativeConsent {
    /**
     * What consent covers for `capability` granted with `params`: null when
     * it needs none; for a capability sensitive as a whole, all its params;
     * for one sensitive through a param (`media` capturing), that param.
     */
    fun scope(capability: String, params: Map<String, List<String>>): Map<String, List<String>>? {
        if (!NativeCapabilities.isSensitive(capability, params)) return null
        val param = NativeCapabilities.sensitiveParam[capability] ?: return params
        return mapOf(param to params[param].orEmpty())
    }

    /** Whether `consented` names every value `scope` does. */
    internal fun covers(consented: Map<String, List<String>>, scope: Map<String, List<String>>): Boolean =
        scope.all { (name, values) -> values.all { it in consented[name].orEmpty() } }
}

/** One App's consent to one capability; `at` is null when the file does not say when. */
data class NativeConsentEntry(
    val appId: String,
    val capability: String,
    val params: Map<String, List<String>>,
    val at: Instant?,
)

/**
 * Consents, in one JSON file of the signed-in account's directory (per
 * instance and account), so signing out deletes them and another account
 * is asked again; consent belongs to the device user of that account:
 * `{ "<appId>": { "<capability>": { "params": {...}, "at":
 * "<ISO 8601>" } } }`. A file that does not parse reads as no consent;
 * every write replaces the file whole (a temporary file, then a rename).
 */
class NativeConsentStore(directory: File, private val now: () -> Instant = Instant::now) {
    companion object {
        const val FILE_NAME = "native-consent.json"

        private fun isScope(value: Any?): Boolean =
            value is Map<*, *> &&
                value.all { (name, values) -> name is String && values is List<*> && values.all { it is String } }

        private fun params(value: Any?): Map<String, List<String>> {
            val out = linkedMapOf<String, List<String>>()
            for ((name, values) in value as? Map<*, *> ?: emptyMap<Any?, Any?>()) {
                val list = values as? List<*> ?: continue
                if (name is String && list.all { it is String }) out[name] = list.map { it as String }
            }
            return out
        }
    }

    private val file = File(directory, FILE_NAME)
    private val lock = Any()

    /** App id -> capability -> entry (`params`, `at`). */
    private fun read(): MutableMap<String, MutableMap<String, Map<*, *>>> {
        val out = linkedMapOf<String, MutableMap<String, Map<*, *>>>()
        val document = runCatching { Json.parse(file.readText()) as? Map<*, *> }.getOrNull() ?: return out
        for ((appId, value) in document) {
            if (appId !is String) continue
            val capabilities = value as? Map<*, *> ?: continue
            val entries = linkedMapOf<String, Map<*, *>>()
            for ((capability, entry) in capabilities) {
                // A record whose params are not a map of string lists is no
                // consent, never an empty scope.
                if (capability is String && entry is Map<*, *> && isScope(entry["params"])) entries[capability] = entry
            }
            out[appId] = entries
        }
        return out
    }

    private fun write(document: Map<String, Map<String, Map<*, *>>>) {
        val directory = file.parentFile
        directory.mkdirs()
        val temporary = File.createTempFile("native-consent", ".tmp", directory)
        try {
            FileOutputStream(temporary).use {
                it.write(Json.stringify(document).toByteArray())
                // The new name must not reach the disk before what is in it.
                it.fd.sync()
            }
            Files.move(
                temporary.toPath(),
                file.toPath(),
                StandardCopyOption.REPLACE_EXISTING,
                StandardCopyOption.ATOMIC_MOVE,
            )
        } finally {
            temporary.delete()
        }
    }

    /**
     * False when there is a file, but not one that says who consented: nothing may be used then, but nothing says
     * either that a consent ended, for which what an App keeps on the device goes.
     */
    fun isReadable(): Boolean =
        synchronized(lock) { !file.exists() || runCatching { Json.parse(file.readText()) is Map<*, *> }.getOrDefault(false) }

    fun isConsented(appId: String, capability: String, scope: Map<String, List<String>>): Boolean =
        synchronized(lock) {
            val entry = read()[appId]?.get(capability) ?: return false
            NativeConsent.covers(params(entry["params"]), scope)
        }

    /** Adds `scope` to what the App's consent to `capability` covers. */
    fun record(appId: String, capability: String, scope: Map<String, List<String>>) {
        synchronized(lock) {
            val document = read()
            val merged = params(document[appId]?.get(capability)?.get("params")).toMutableMap()
            for ((name, values) in scope) merged[name] = (merged[name].orEmpty() + values).distinct().sorted()
            document.getOrPut(appId) { linkedMapOf() }[capability] = mapOf("params" to merged, "at" to now().toString())
            write(document)
        }
    }

    fun revoke(appId: String, capability: String) {
        synchronized(lock) {
            val document = read()
            val capabilities = document[appId] ?: return
            if (capabilities.remove(capability) == null) return
            if (capabilities.isEmpty()) document.remove(appId)
            write(document)
        }
    }

    fun revokeApp(appId: String) {
        synchronized(lock) {
            val document = read()
            if (document.remove(appId) != null) write(document)
        }
    }

    /** Every consent, for the shell's settings, by App and capability. */
    fun entries(): List<NativeConsentEntry> =
        synchronized(lock) {
            read()
                .flatMap { (appId, capabilities) ->
                    capabilities.map { (capability, entry) ->
                        NativeConsentEntry(
                            appId,
                            capability,
                            params(entry["params"]),
                            (entry["at"] as? String)?.let { runCatching { Instant.parse(it) }.getOrNull() },
                        )
                    }
                }
                .sortedWith(compareBy({ it.appId }, { it.capability }))
        }
}

/** What came of asking the device's user. */
enum class NativeConsentAnswer {
    YES,
    NO,

    /** They were not asked, or did not answer: no window, the App left the screen, the prompt was closed for them. */
    UNANSWERED,
}

/** Asks the device's user; the shell's prompt names the App. */
fun interface NativeConsentPrompt {
    fun ask(appName: String, capability: String, scope: Map<String, List<String>>): CompletionStage<NativeConsentAnswer>

    companion object {
        /** For an engine nobody looks at (a task, a tap, a widget): it only uses what the user agreed to before. */
        val NEVER = NativeConsentPrompt { _, _, _ -> CompletableFuture.completedFuture(NativeConsentAnswer.UNANSWERED) }
    }
}

enum class NativeConsentDecision {
    ALLOWED,
    REFUSED,

    /** The user would have to be asked, and cannot be now. */
    NOT_IN_FRONT,
}

/**
 * Decides whether an App may use a capability's sensitive part now: yes
 * when it has none or the user consented before; otherwise the user is
 * asked. Only a yes is kept. After a no this gate, which is one run of the
 * App, asks no more; the next run may. One question at a time: calls made
 * meanwhile wait and share its answer.
 *
 * Every shell's gate runs the cases of
 * `mobile/native/fixtures/native-consent/gate.json`.
 */
class NativeConsentGate(val store: NativeConsentStore, private val prompt: NativeConsentPrompt) {
    private val refused = mutableSetOf<Pair<String, Map<String, List<String>>>>()

    /**
     * Blocks while the user decides. A yes is kept on the thread that
     * completes the prompt, before anything that thread does next: a shell
     * that ends its prompts there before a sign-out never keeps one after.
     */
    @Synchronized
    fun decide(appId: String, appName: String, capability: String, params: Map<String, List<String>>): NativeConsentDecision {
        val scope = NativeConsent.scope(capability, params) ?: return NativeConsentDecision.ALLOWED
        if (store.isConsented(appId, capability, scope)) return NativeConsentDecision.ALLOWED
        if (capability to scope in refused) return NativeConsentDecision.REFUSED
        val answer =
            runCatching {
                prompt
                    .ask(appName, capability, scope)
                    .thenApply { answer ->
                        // Not kept when the file cannot be written: asked again next time.
                        if (answer == NativeConsentAnswer.YES) runCatching { store.record(appId, capability, scope) }
                        answer
                    }
                    .toCompletableFuture()
                    .join()
            }
        return when (answer.getOrNull()) {
            NativeConsentAnswer.YES -> NativeConsentDecision.ALLOWED
            NativeConsentAnswer.NO -> NativeConsentDecision.REFUSED.also { refused += capability to scope }
            else -> NativeConsentDecision.NOT_IN_FRONT
        }
    }
}
