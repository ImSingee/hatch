package dev.hatch.app.core

import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.NoSuchFileException
import java.time.Instant
import java.util.concurrent.CompletableFuture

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
     * for one sensitive through a param (`media` capturing), that param. Of
     * health data, the types this client can use: the question names no
     * other, so that a yes covers none, and a newer client asks about it;
     * null when it can use none of them.
     */
    fun scope(capability: String, params: Map<String, List<String>>): Map<String, List<String>>? {
        if (!NativeCapabilities.isSensitive(capability, params)) return null
        NativeCapabilities.sensitiveParam[capability]?.let { return mapOf(it to params[it].orEmpty()) }
        if (capability != Health.CAPABILITY) return params
        val types = params.mapValues { (name, _) -> HealthType.granted(params, name).map { it.id } }
        return types.takeIf { it.values.any(List<String>::isNotEmpty) }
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
 * "<ISO 8601>" } } }`. While the file cannot be read or does not parse,
 * nothing may be used, but nothing says either that a consent ended, for
 * which what an App keeps on the device goes; every write replaces the
 * file whole (a temporary file, then a rename).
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

    /** App id -> capability -> entry (`params`, `at`); null where the file does not parse. Throws [IOException] when it cannot be read. */
    private fun read(): MutableMap<String, MutableMap<String, Map<*, *>>>? {
        val out = linkedMapOf<String, MutableMap<String, Map<*, *>>>()
        val text =
            try {
                Files.readAllBytes(file.toPath()).decodeToString()
            } catch (_: NoSuchFileException) {
                return out
            }
        val document = runCatching { Json.parse(text) as? Map<*, *> }.getOrNull() ?: return null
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

    private fun write(document: Map<String, Map<String, Map<*, *>>>) = AppStorage.write(file, Json.stringify(document).toByteArray())

    /** What the file has says nothing, so it allows nothing: the next yes starts it anew. */
    class Damaged : IOException("The consents are damaged.")

    private fun known() = read() ?: throw Damaged()

    fun isConsented(appId: String, capability: String, scope: Map<String, List<String>>): Boolean = stands(appId, capability, scope) == true

    /** Whether the consent stands; null when the file does not say. */
    fun stands(appId: String, capability: String, scope: Map<String, List<String>>): Boolean? =
        synchronized(lock) {
            val document = runCatching { read() }.getOrNull() ?: return null
            val entry = document[appId]?.get(capability) ?: return false
            NativeConsent.covers(params(entry["params"]), scope)
        }

    /** Adds `scope` to what the App's consent to `capability` covers. A damaged file starts anew; throws [IOException] when it cannot be read or written. */
    fun record(appId: String, capability: String, scope: Map<String, List<String>>) {
        synchronized(lock) {
            val document = read() ?: linkedMapOf()
            val merged = params(document[appId]?.get(capability)?.get("params")).toMutableMap()
            for ((name, values) in scope) merged[name] = (merged[name].orEmpty() + values).distinct().sorted()
            document.getOrPut(appId) { linkedMapOf() }[capability] = mapOf("params" to merged, "at" to now().toString())
            write(document)
        }
    }

    /** Throws [IOException] when it may still stand: it could not be written, or the file not be read. */
    fun revoke(appId: String, capability: String) {
        synchronized(lock) {
            val document = known()
            val capabilities = document[appId] ?: return
            if (capabilities.remove(capability) == null) return
            if (capabilities.isEmpty()) document.remove(appId)
            write(document)
        }
    }

    /** Keeps of the App's consent to `capability` no more than `scope`. Throws as [revoke] does. */
    fun narrow(appId: String, capability: String, scope: Map<String, List<String>>) {
        synchronized(lock) {
            val document = known()
            val entry = document[appId]?.get(capability) ?: return
            val before = params(entry["params"])
            val after = before.mapValues { (name, values) -> values.filter { it in scope[name].orEmpty() } }
            if (after == before) return
            document.getValue(appId)[capability] = entry + ("params" to after)
            write(document)
        }
    }

    fun revokeApp(appId: String) {
        synchronized(lock) {
            val document = known()
            if (document.remove(appId) != null) write(document)
        }
    }

    /** Every consent, for the shell's settings, by App and capability. Throws [IOException] when the file does not say: that is not none. */
    fun entries(): List<NativeConsentEntry> =
        synchronized(lock) {
            known()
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
    /** Completes [answer], from any thread. A yes is kept by the time that returns, so a shell can order it before what it does next. */
    fun ask(appName: String, capability: String, scope: Map<String, List<String>>, answer: CompletableFuture<NativeConsentAnswer>)

    companion object {
        /** For an engine nobody looks at (a task, a tap, a widget): it only uses what the user agreed to before. */
        val NEVER = NativeConsentPrompt { _, _, _, answer -> answer.complete(NativeConsentAnswer.UNANSWERED) }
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
 * meanwhile for the same wait and share what comes of it.
 *
 * Every shell's gate runs the cases of
 * `clients/phone-core/fixtures/native-consent/gate.json`.
 */
class NativeConsentGate(val store: NativeConsentStore, private val prompt: NativeConsentPrompt) {
    private val refused = mutableSetOf<Pair<String, Map<String, List<String>>>>()

    /** What calls wait for now. */
    private val underway = mutableMapOf<Pair<String, Map<String, List<String>>>, CompletableFuture<NativeConsentDecision>>()
    private val asking = Any()

    /**
     * Blocks while the user decides. A yes is kept on the thread that
     * completes the prompt, before anything that thread does next: a shell
     * that ends its prompts there before a sign-out never keeps one after.
     */
    fun decide(appId: String, appName: String, capability: String, params: Map<String, List<String>>): NativeConsentDecision {
        val scope = NativeConsent.scope(capability, params) ?: return NativeConsentDecision.ALLOWED
        val question = capability to scope
        val mine = CompletableFuture<NativeConsentDecision>()
        synchronized(underway) { underway.putIfAbsent(question, mine) }?.let { return it.join() }
        var decision = NativeConsentDecision.NOT_IN_FRONT
        try {
            decision = synchronized(asking) { ask(appId, appName, capability, scope) }
        } finally {
            // First: a call from here on is not one that waited.
            synchronized(underway) { underway.remove(question) }
            mine.complete(decision)
        }
        return decision
    }

    private fun ask(appId: String, appName: String, capability: String, scope: Map<String, List<String>>): NativeConsentDecision {
        if (store.isConsented(appId, capability, scope)) return NativeConsentDecision.ALLOWED
        if (capability to scope in refused) return NativeConsentDecision.REFUSED
        val answer = CompletableFuture<NativeConsentAnswer>()
        // Before the prompt can complete it: attached later, this could run on this thread, after a sign-out.
        val kept =
            answer.thenApply {
                // Not kept when the file cannot be written: asked again next time.
                if (it == NativeConsentAnswer.YES) runCatching { store.record(appId, capability, scope) }
                it
            }
        val given =
            runCatching {
                prompt.ask(appName, capability, scope, answer)
                kept.join()
            }
        return when (given.getOrNull()) {
            NativeConsentAnswer.YES -> NativeConsentDecision.ALLOWED
            NativeConsentAnswer.NO -> NativeConsentDecision.REFUSED.also { refused += capability to scope }
            else -> NativeConsentDecision.NOT_IN_FRONT
        }
    }
}
