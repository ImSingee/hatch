package dev.hatch.shell

import dev.hatch.app.core.Json
import dev.hatch.app.core.RuntimeTrust
import dev.hatch.app.core.TrustRefresh
import dev.hatch.app.core.TrustStore
import java.io.File
import java.io.FileInputStream
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * A package the trust store verified: what NSH read from its signed header,
 * and NSH's own package for an engine to run ([handle]). Whoever holds it
 * closes it unless an engine took it (`NshView.runPackage` takes it over).
 */
class OpenedPackage(val id: String, val version: String, val build: Long, val handle: AutoCloseable? = null) : AutoCloseable {
    override fun close() {
        handle?.close()
    }
}

/** An NSH trust store as the host uses it (`NshTrust`). */
interface PackageStore : TrustStore {
    /**
     * Verifies the package at [file] (signature, release key, revocations,
     * runtime, its build against the highest accepted) and records its build
     * as accepted. Throws [dev.hatch.app.core.PackageRefusedException] when
     * the store refuses it, and any other exception when it could not decide.
     */
    fun openPackage(file: File): OpenedPackage
}

/**
 * The one trust store of an instance (`docs/platform-ui-host.md`, "Verifying
 * it"), kept in `<directory>/trust`. The platform UI's packages and the
 * instance's App packages open in it, so it is shared by everything the host
 * starts for the instance, and one caller uses it at a time.
 *
 * NSH opens a store trusting no root and saves only its revocation list and
 * accepted builds. The roots of the last material applied are kept beside it
 * (`roots.json`), so a cached package opens before the network answers,
 * against the last revocation list applied.
 *
 * NSH records a package's build when it opens it. [probe] therefore opens a
 * package in a throwaway copy of the store (under [scratch]): a package a
 * later check refuses must not make the store refuse the cached one.
 *
 * NSH's work runs on [io]; the callers may be on the host's thread.
 */
class InstanceTrust(
    private val directory: File,
    private val scratch: File,
    private val io: CoroutineContext = Dispatchers.IO,
    /**
     * An [apply] revokes more than the store did (a newer list, or a root the
     * instance dropped), whether or not it could keep that: the Apps that run
     * from the store are checked again. Given the list, if there was one.
     */
    private val revoking: (String?) -> Unit = {},
    private val makeStore: (File) -> PackageStore,
) {
    /** Nothing was applied yet: the store trusts no root. */
    class NoRoots : Exception("No trust material was applied yet.")

    /** The instance was removed: its store is gone and opens nothing. */
    class Removed : Exception("The instance was removed.")

    private val lock = Mutex()

    /** Held by the one [refresh] that runs. */
    private val refreshing = Mutex()

    /** How many times the material was asked for, and the last answer with the number of its request. */
    private val requests = AtomicInteger()
    private var answer: Pair<Int, RuntimeTrust>? = null
    private var store: PackageStore? = null
    private var removed = false

    private val stateDirectory = File(directory, "trust")
    private val rootsFile = File(stateDirectory, "roots.json")
    private val stateFile = File(stateDirectory, "nsh-trust.json")
    private val sequenceFile = File(stateDirectory, "revocations-sequence")

    /** The sequence of the last revocation list applied ([TrustRefresh]). */
    private fun appliedSequence(): Int = runCatching { sequenceFile.readText().trim().toInt() }.getOrDefault(0)

    /**
     * The roots of the last material applied, kept here as well as in
     * [rootsFile]: keeping them there may fail after the store took them.
     */
    private var appliedRoots: List<String>? = null

    /** The roots of the last material applied. */
    private fun roots(): List<String> =
        appliedRoots
            ?: runCatching { (Json.parse(rootsFile.readText()) as? List<*>)?.filterIsInstance<String>() }.getOrNull()
            ?: emptyList()

    /**
     * Asks the instance for its material ([fetch]) and hands it to [use],
     * which applies it, one caller at a time: the material names no version
     * of its roots, so of two answers under way at once the older one could
     * be applied last and bring back a root the instance dropped. A caller
     * that waited takes an answer asked for since it came instead of asking
     * again. Opening packages does not wait for this.
     */
    suspend fun <T> refresh(fetch: suspend () -> RuntimeTrust, use: suspend (RuntimeTrust) -> T): T {
        val earlier = requests.get()
        return refreshing.withLock {
            val shared = answer?.takeIf { it.first > earlier }?.second
            if (shared != null) return@withLock use(shared)
            val request = requests.incrementAndGet()
            val material = fetch()
            answer = request to material
            use(material)
        }
    }

    /**
     * Brings the store up to the instance's material: its roots, and its
     * revocation list when it is newer than the one applied. The host calls
     * it from [refresh], which keeps an older answer from coming last.
     * [revokes] runs, as [revoking] does, when the material revokes more than
     * the store did, also when the apply fails after.
     */
    suspend fun apply(material: RuntimeTrust, revokes: () -> Unit = {}) {
        var more = false
        try {
            turn {
                val dropped = !material.roots.containsAll(roots())
                more = dropped || (material.revocations != null && material.revocationSequence > appliedSequence())
                // NSH keeps every root a store was given until it closes: a root
                // the instance dropped goes with a store opened afresh.
                if (dropped) replace(null)
                // From here on these are the roots, kept or not: a root the
                // instance dropped is not trusted again from the file.
                if (material.initialized) appliedRoots = material.roots
                TrustRefresh(sequenceFile, stateFile)
                    .refresh(
                        current(),
                        material,
                        reopen = { makeStore(stateDirectory).also { replace(it) } },
                        fresh = { ThrowawayStore(scratch, makeStore) },
                    )
                stateDirectory.mkdirs()
                val partial = File(stateDirectory, "roots.json.partial")
                partial.writeText(Json.stringify(material.roots))
                check(partial.renameTo(rootsFile)) { "Could not keep the instance's roots." }
            }
        } finally {
            if (more) {
                revoking(material.revocations)
                revokes()
            }
        }
    }

    /**
     * Opens [file] in the store, which records its build as accepted. Throws
     * [dev.hatch.app.core.PackageRefusedException] when the store refuses
     * it, [NoRoots] before any material was applied, and any other exception
     * when the file could not be read or the store could not decide: only a
     * refusal is a verdict on the package.
     */
    suspend fun open(file: File): OpenedPackage =
        turn {
            readable(file)
            val store = current()
            val roots = roots().ifEmpty { throw NoRoots() }
            for (root in roots) store.addRoot(root)
            store.openPackage(file)
        }

    /**
     * Opens [file] in a copy of the store and throws the copy away: the same
     * verdict as [open], and nothing recorded. Without [acceptedBuilds] the
     * copy keeps the revocations but not the builds accepted, so a package
     * that runs is not refused because a newer build was accepted after it
     * started. A [revocations] list (the instance's, signed) is given to the
     * copy too: the store may have taken a list it could not save, and the
     * copy starts from what it saved. A copy that holds it, or a newer one,
     * ignores it.
     */
    suspend fun probe(file: File, acceptedBuilds: Boolean = true, revocations: String? = null): OpenedPackage =
        turn {
            readable(file)
            val roots = roots().ifEmpty { throw NoRoots() }
            scratch.mkdirs()
            val copy = Files.createTempDirectory(scratch.toPath(), "trust-probe-").toFile()
            try {
                // NSH reads its second copy when the first is damaged or missing.
                for (state in listOf(stateFile, File(stateDirectory, "${stateFile.name}.bak"))) {
                    if (!state.exists()) continue
                    var saved = state.readText()
                    if (!acceptedBuilds) {
                        val parsed = runCatching { Json.parse(saved) }.getOrNull() as? Map<*, *>
                        if (parsed != null) saved = Json.stringify(parsed + ("builds" to emptyMap<String, Any>()))
                    }
                    File(copy, state.name).writeText(saved)
                }
                val probe = makeStore(copy)
                try {
                    for (root in roots) probe.addRoot(root)
                    revocations?.let { probe.updateRevocations(it) }
                    probe.openPackage(file)
                } finally {
                    probe.close()
                }
            } finally {
                copy.deleteRecursively()
            }
        }

    /**
     * Forgets the store and everything kept with it, once no caller uses it.
     * Every later call throws [Removed], so nothing writes the store back; an
     * instance added again gets a new [InstanceTrust].
     */
    suspend fun remove() {
        lock.withLock {
            removed = true
            withContext(io) {
                replace(null)
                stateDirectory.deleteRecursively()
            }
        }
    }

    private fun current(): PackageStore = store ?: makeStore(stateDirectory).also { store = it }

    /** Closes the store in use and keeps [next] instead. */
    private fun replace(next: PackageStore?) {
        val previous = store
        store = next
        if (previous !== next) previous?.close()
    }

    /**
     * Runs [body] on [io] once no other caller uses the store. NSH's work is
     * not given up half way, and what it opened reaches the caller, who
     * closes it: a caller cancelled meanwhile would leave it open. The
     * return from [io] is made under [NonCancellable] too, since coming back
     * through a dispatch would otherwise check the caller's cancellation and
     * drop the result.
     */
    private suspend fun <T> turn(body: () -> T): T =
        lock.withLock {
            if (removed) throw Removed()
            withContext(NonCancellable) { withContext(io) { body() } }
        }

    private companion object {
        /** A file NSH can read, so what it throws next is about the package (NSH calls a missing file a refusal). */
        fun readable(file: File) {
            FileInputStream(file).close()
        }
    }
}

/** A store in a directory of its own, removed with it: [TrustRefresh]'s check of a revocation list the real store refused. */
private class ThrowawayStore(scratch: File, makeStore: (File) -> PackageStore) : TrustStore {
    private val directory = scratch.also { it.mkdirs() }.let { Files.createTempDirectory(it.toPath(), "trust-fresh-").toFile() }
    private val store =
        try {
            makeStore(directory)
        } catch (error: Throwable) {
            directory.deleteRecursively()
            throw error
        }

    override fun addRoot(publicKey: String): Boolean = store.addRoot(publicKey)

    override fun updateRevocations(json: String): Boolean = store.updateRevocations(json)

    override fun close() {
        store.close()
        directory.deleteRecursively()
    }
}
