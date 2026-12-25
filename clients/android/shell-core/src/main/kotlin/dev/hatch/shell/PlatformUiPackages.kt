package dev.hatch.shell

import dev.hatch.app.core.Json
import dev.hatch.app.core.PackageRefusedException
import dev.hatch.app.core.PlatformException
import dev.hatch.app.core.PlatformUiCheck
import dev.hatch.app.core.PlatformUiGrant
import dev.hatch.app.core.PlatformUiPackageInfo
import dev.hatch.app.core.RuntimeTrust
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.Collections
import java.util.UUID
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

/**
 * Where an instance's platform UI package and its trust material come from
 * (`PlatformClient` with the instance's session).
 */
interface PlatformUiSource {
    /** `GetPlatformUiPackage` with `description_only`. */
    suspend fun describe(): PlatformUiPackageInfo

    /** The description and the bytes, whole and matching its size and SHA-256; none larger than [maxSize]. */
    suspend fun download(maxSize: Int): Pair<PlatformUiPackageInfo, ByteArray>

    /** `GetAppRuntimeTrust`. */
    suspend fun runtimeTrust(): RuntimeTrust
}

/** What an engine for an instance runs. */
sealed interface PlatformUiChoice {
    /** The app's own copy. */
    data object BuiltIn : PlatformUiChoice

    /** The instance's package, verified, with the description it came with. The engine takes [opened] over. */
    class Instance(val opened: OpenedPackage, val info: PlatformUiPackageInfo) : PlatformUiChoice
}

/** What a background refresh found. */
enum class PlatformUiRefresh {
    /** The cached package is what the instance serves. */
    Current,

    /** A newer package passed every check; it runs from the next start. */
    Staged,

    /** The instance has no package for hosts: the cache was dropped, and the next start runs the built-in copy. */
    Dropped,

    /** The new trust material refuses the package that runs: stop its engine. */
    Revoked,
}

/** The answer the instance did not give in time. */
class PlatformUiTimeout : Exception("The instance did not answer in time.")

/**
 * The instance's copy of the platform UI on this device
 * (`docs/platform-ui-host.md`, "The instance's package"): the package that
 * last passed every check, per instance, started at once and checked against
 * the instance in the background.
 *
 * Per instance, its directory holds each verified package by its SHA-256
 * (`<sha256>.nshpkg`) and `current.json`, the description of the one a start
 * runs. The package an engine runs stays on disk while it runs, so a
 * revocation can be checked against it; a start removes the others. A
 * package larger than [MAX_SIZE] is refused before it downloads.
 *
 * Called on the host's thread; file and NSH work runs on [io].
 */
class PlatformUiPackages(
    /** Where an instance's packages are kept. */
    private val directory: (String) -> File,
    /** The instance's trust store, shared with its Apps. */
    private val trust: (String) -> InstanceTrust,
    private val hostGrant: PlatformUiGrant,
    private val hostMajors: IntRange,
    /** What identifies this build of the app (its built-in copy): a package refused by one build may pass the next one's checks. */
    private val hostBuild: String,
    /** How long a refresh waits for the description and the trust material. */
    private val budgetMillis: Long = 5_000,
    private val io: CoroutineContext = Dispatchers.IO,
) {
    /** Bumped when an instance is removed: a refresh begun before stops at its next step and writes nothing. */
    private val generations = mutableMapOf<String, Int>()

    /** The refreshes under way per instance, which a removal gives up. */
    private val underway = mutableMapOf<String, MutableSet<Job>>()

    /** Package files a refresh is staging: a start leaves them alone (it may prune on [io]). */
    private val staging: MutableSet<String> = Collections.synchronizedSet(mutableSetOf())

    // The cache

    private fun file(origin: String, sha256: String) = File(directory(origin), "$sha256.nshpkg")

    private fun currentFile(origin: String) = File(directory(origin), "current.json")

    private fun refusedFile(origin: String) = File(directory(origin), "refused.json")

    /** The description of the cached package, if its file is there. */
    private fun cached(origin: String): PlatformUiPackageInfo? {
        val map = runCatching { Json.parse(currentFile(origin).readText()) as? Map<*, *> }.getOrNull() ?: return null
        val info = PlatformUiPackageInfo.parse(map)?.takeIf { isDigest(it.sha256) } ?: return null
        return info.takeIf { file(origin, it.sha256).exists() }
    }

    /**
     * Whether [pkg] still holds the package [info] describes. One damaged on
     * disk is deleted, not refused (the instance's package is fine): with
     * its file gone it is not the cached package, and the next check
     * downloads it again. A file that cannot be read counts as intact here;
     * opening it says more.
     */
    private fun intact(pkg: File, info: PlatformUiPackageInfo): Boolean {
        val sha256 =
            try {
                sha256(pkg)
            } catch (unreadable: IOException) {
                return true
            }
        if (sha256 == info.sha256) return true
        pkg.delete()
        return false
    }

    /** Drops the cached package: the next start runs the built-in copy. A package an engine runs keeps its file until the next start. */
    private fun drop(origin: String) {
        currentFile(origin).delete()
    }

    /**
     * The package of [sha256] did not start, or failed a check: it is
     * dropped, and not downloaded again while the instance serves it and this
     * build of the app runs.
     */
    suspend fun refuse(origin: String, sha256: String) = withContext(io) { refuseNow(origin, sha256) }

    private fun refuseNow(origin: String, sha256: String) {
        if (cached(origin)?.sha256 == sha256) drop(origin)
        val digests = refused(origin)
        if (sha256 in digests) return
        val record = mapOf("hostBuild" to hostBuild, "digests" to (digests + sha256).takeLast(8))
        runCatching { write(refusedFile(origin), Json.stringify(record)) }
    }

    /** The digests this build of the app refused for the instance. */
    private fun refused(origin: String): List<String> {
        val record = runCatching { Json.parse(refusedFile(origin).readText()) as? Map<*, *> }.getOrNull() ?: return emptyList()
        if (record["hostBuild"] != hostBuild) return emptyList()
        return (record["digests"] as? List<*>)?.filterIsInstance<String>() ?: emptyList()
    }

    /**
     * Forgets everything kept for the instance. A refresh under way for it is
     * given up (a download is cut off), and the files go once it stopped.
     */
    suspend fun remove(origin: String) {
        generations[origin] = (generations[origin] ?: 0) + 1
        underway[origin]?.toList()?.forEach { it.cancelAndJoin() }
        withContext(io) { directory(origin).deleteRecursively() }
    }

    /** Throws once the instance was removed since [generation]. */
    private fun ensure(origin: String, generation: Int) {
        if ((generations[origin] ?: 0) != generation) throw CancellationException("The instance was removed.")
    }

    // Starting

    /**
     * What an engine for [origin] starts with, without the network: the
     * cached package if it still passes every check against the last trust
     * material applied, else the built-in copy. A cached package that fails
     * is dropped; one that cannot be checked yet (no material applied, a file
     * or store that could not be read) is kept.
     */
    suspend fun choose(origin: String): PlatformUiChoice {
        val info = withContext(io) { prune(origin); cached(origin) } ?: return PlatformUiChoice.BuiltIn
        val pkg = file(origin, info.sha256)
        if (!withContext(io) { intact(pkg, info) }) return PlatformUiChoice.BuiltIn
        try {
            val opened = trust(origin).open(pkg)
            val passes =
                try {
                    withContext(io) { readOrNull(pkg)?.let { passes(opened, info, it) } }
                } catch (stopped: Throwable) {
                    opened.close()
                    throw stopped
                }
            if (passes == true) return PlatformUiChoice.Instance(opened, info)
            opened.close()
            if (passes == false) withContext(io) { refuseNow(origin, info.sha256) }
        } catch (refused: PackageRefusedException) {
            withContext(io) { refuseNow(origin, info.sha256) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (undecided: Exception) {
            // No material applied yet, the file could not be read or the store did not open: keep it.
        }
        return PlatformUiChoice.BuiltIn
    }

    /**
     * Removes every package file but the cached one and those a refresh is
     * staging. Each file is checked against [staging] first and the cached
     * package read afresh after: a refresh names its package in
     * `current.json` before it leaves [staging], so one it just made the
     * cached package is never taken.
     */
    internal fun prune(origin: String) {
        for (file in directory(origin).listFiles().orEmpty()) {
            if (file.extension != "nshpkg" || file.path in staging) continue
            if (file.name != cached(origin)?.let { "${it.sha256}.nshpkg" }) file.delete()
        }
    }

    /** Checks 3 to 5 ("Verifying it") on a package the store opened from [bytes]. */
    private fun passes(opened: OpenedPackage, described: PlatformUiPackageInfo, bytes: ByteArray): Boolean =
        PlatformUiCheck.refusal(opened.id, opened.version, described, hostMajors, bytes, hostGrant) == null

    // Refreshing

    /**
     * Checks the instance in the background: applies its trust material,
     * checks the package that runs ([running], null for the built-in copy)
     * and the cached one against it, and downloads and checks a package the
     * instance serves that differs from the cached one.
     *
     * A revocation of the running package is reported at once, before any
     * download: the caller stops that engine, and the engine that replaces it
     * fetches the package the instance re-signed, if any, for its next start.
     *
     * Throws when the instance did not answer within the budget, or with an
     * error that asking again may cure, a failed download included, unless
     * the trust material it did give revokes the package that runs: the
     * caller asks again later. A failed download changes nothing; a package
     * that fails a check is not downloaded again while the instance serves
     * it. Throws [CancellationException] once the instance was removed.
     */
    suspend fun refresh(origin: String, source: PlatformUiSource, running: PlatformUiPackageInfo?): PlatformUiRefresh =
        coroutineScope {
            val generation = generations[origin] ?: 0
            val work = async { refreshing(origin, source, running, generation) }
            val jobs = underway.getOrPut(origin) { mutableSetOf() }
            jobs += work
            // Under way until it really ended, not when its caller gave up:
            // accepting a build goes on, and a removal must wait for it.
            work.invokeOnCompletion {
                jobs -= work
                if (jobs.isEmpty()) underway.remove(origin, jobs)
            }
            work.await()
        }

    private suspend fun refreshing(
        origin: String,
        source: PlatformUiSource,
        running: PlatformUiPackageInfo?,
        generation: Int,
    ): PlatformUiRefresh {
        // The description first: the instance creates its signing keys on the first package request.
        var described: PlatformUiPackageInfo? = null
        // A description that fails does not keep the trust material from
        // being applied: the package that runs is checked for revocations
        // first, and the failure reported after.
        var describeFailure: Exception? = null
        // The instance serves no package, and none runs: its trust material
        // is still applied (App packages share the store), but a failure to
        // get or apply it does not turn the answer into one to ask again.
        var droppedIdle = false
        try {
            described = within { source.describe() }
        } catch (error: PlatformException) {
            if (!isDefinite(error)) {
                describeFailure = error
            } else {
                // The engine that runs keeps running; the next start runs the
                // built-in copy. A package that runs is still checked against
                // the trust material below.
                ensure(origin, generation)
                withContext(io) { drop(origin) }
                droppedIdle = running == null
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            describeFailure = error
        }
        ensure(origin, generation)
        // The store may have taken a revocation list before keeping it
        // failed: the package that runs is checked against what the store
        // holds now, and the failure reported after.
        var applyFailure: Exception? = null
        val trust = trust(origin)
        // The budget is for the instance's answer, not for an App's open
        // that asks for the same material first.
        val refresh: suspend () -> RuntimeTrust = {
            trust.refresh({ within { source.runtimeTrust() } }) { material ->
                ensure(origin, generation)
                try {
                    trust.apply(material)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    applyFailure = error
                }
                material
            }
        }
        val material = if (droppedIdle) attempt(refresh) ?: return PlatformUiRefresh.Dropped else refresh()
        ensure(origin, generation)

        // Revocations, checked without the builds accepted since: a newer
        // build accepted after this one started does not stop it. A package
        // that cannot be checked (its file is gone, the store failed) counts
        // as revoked: the engine starts again on what passes. Only a verdict
        // refuses it for good.
        // The instance's list goes with each check: the store may have taken
        // it without saving it (`applyFailure`).
        val verdict = running?.let { attempt { check(origin, it, acceptedBuilds = false, material.revocations) } }
        val revoked = running != null && verdict != true
        ensure(origin, generation)
        var cachedRefused = false
        val cached = withContext(io) { cached(origin) }
        if (cached != null) {
            val passes = if (cached.sha256 == running?.sha256) verdict != false else attempt { check(origin, cached, revocations = material.revocations) } != false
            ensure(origin, generation)
            if (!passes) {
                withContext(io) { refuseNow(origin, cached.sha256) }
                cachedRefused = true
            }
        }
        // A revoked package must not keep the session while a replacement downloads.
        if (revoked) {
            // One the check could not open is not refused, but no start runs
            // it again until a check took it: the store may open what the
            // check cannot, and every restart would stop it again.
            if (verdict == null) withContext(io) { if (cached(origin)?.sha256 == running?.sha256) drop(origin) }
            return PlatformUiRefresh.Revoked
        }
        if (droppedIdle) return PlatformUiRefresh.Dropped
        applyFailure?.let { throw it }
        describeFailure?.let { throw it }
        var serves = described ?: return PlatformUiRefresh.Dropped
        if (cachedRefused) {
            // The instance may serve the package re-signed since.
            attempt { within { source.describe() } }?.let { serves = it }
            ensure(origin, generation)
        }
        val known = withContext(io) { serves.sha256 == cached(origin)?.sha256 || serves.sha256 in refused(origin) }
        if (known) return PlatformUiRefresh.Current
        // Too large to download: refused like a package that failed a check.
        if (serves.size > MAX_SIZE) {
            withContext(io) { refuseNow(origin, serves.sha256) }
            return PlatformUiRefresh.Current
        }
        return when (stage(origin, source, generation)) {
            Staged.Staged -> PlatformUiRefresh.Staged
            Staged.Refused -> PlatformUiRefresh.Current
            Staged.Dropped -> PlatformUiRefresh.Dropped
        }
    }

    /** Whether the store still takes the package of [info]; null when its file is gone or could not be read. */
    private suspend fun check(
        origin: String,
        info: PlatformUiPackageInfo,
        acceptedBuilds: Boolean = true,
        revocations: String? = null,
    ): Boolean? {
        val pkg = file(origin, info.sha256)
        if (!withContext(io) { pkg.exists() && intact(pkg, info) }) return null
        val opened =
            try {
                trust(origin).probe(pkg, acceptedBuilds, revocations)
            } catch (refused: PackageRefusedException) {
                return false
            }
        return opened.use { withContext(io) { readOrNull(pkg)?.let { bytes -> passes(it, info, bytes) } } }
    }

    private enum class Staged {
        /** The package passed every check and is the cached one now. */
        Staged,

        /** It failed a check, or is too large: not downloaded again. */
        Refused,

        /** The instance serves none for hosts: the cache was dropped. */
        Dropped,
    }

    /**
     * Downloads the instance's package into a staging file, checks it in a
     * copy of the store and then the rest, and only then accepts it in the
     * store and makes it the cached package. Throws when asking again may
     * succeed (the download, a read or a write failed). Only the store's
     * refusal or a failed check refuses the package, never a failure to read
     * or write it.
     */
    private suspend fun stage(origin: String, source: PlatformUiSource, generation: Int): Staged {
        val dir = directory(origin)
        // Not `.nshpkg`: a start's pruning never takes it.
        val stagingFile = File(dir, "staging-${UUID.randomUUID()}.download")
        staging += stagingFile.path
        try {
            val (info, bytes) = source.download(MAX_SIZE)
            ensure(origin, generation)
            if (!isDigest(info.sha256)) return Staged.Refused
            if (bytes.size > MAX_SIZE) {
                withContext(io) { refuseNow(origin, info.sha256) }
                return Staged.Refused
            }
            withContext(io) {
                dir.mkdirs()
                stagingFile.writeBytes(bytes)
            }
            val trust = trust(origin)
            val opened =
                try {
                    trust.probe(stagingFile)
                } catch (refused: PackageRefusedException) {
                    ensure(origin, generation)
                    withContext(io) { refuseNow(origin, info.sha256) }
                    return Staged.Refused
                }
            val passes = opened.use { passes(it, info, bytes) }
            ensure(origin, generation)
            if (!passes) {
                withContext(io) { refuseNow(origin, info.sha256) }
                return Staged.Refused
            }
            val target = file(origin, info.sha256)
            // Kept from a start's pruning until it is the cached package.
            staging += target.path
            try {
                // Not given up half way: once the store accepted the build, it
                // refuses older ones, so the cache must name this one.
                withContext(NonCancellable) {
                    withContext(io) {
                        target.delete()
                        if (!stagingFile.renameTo(target)) throw IOException("Could not keep the package.")
                    }
                    // Records the build: older ones are refused from now on.
                    trust.open(target).close()
                    withContext(io) { write(currentFile(origin), Json.stringify(info.toMap())) }
                }
            } finally {
                staging -= target.path
            }
            ensure(origin, generation)
            return Staged.Staged
        } catch (error: PlatformException) {
            if (!isDefinite(error)) throw error
            ensure(origin, generation)
            withContext(io) { drop(origin) }
            return Staged.Dropped
        } finally {
            stagingFile.delete()
            staging -= stagingFile.path
        }
    }

    /** [body], or [PlatformUiTimeout] once the budget passed. */
    private suspend fun <T> within(body: suspend () -> T): T =
        try {
            withTimeout(budgetMillis) { body() }
        } catch (timeout: TimeoutCancellationException) {
            throw PlatformUiTimeout()
        }

    /** [body], or null when it failed; a cancellation goes through. */
    private suspend fun <T> attempt(body: suspend () -> T?): T? =
        try {
            body()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            null
        }

    companion object {
        /** The largest package the host downloads, as the desktop host. */
        const val MAX_SIZE = 64 * 1024 * 1024

        /**
         * An answer that holds until the instance changes: it has no package
         * for hosts, or it is older than the method (`unimplemented`, or
         * `not_found` from an instance older than the procedure).
         */
        fun isDefinite(error: PlatformException): Boolean =
            error.code == "unimplemented" || error.code == "not_found" || error.publicCode == "PLATFORM_UI_UNAVAILABLE"

        private fun isDigest(text: String) = text.length == 64 && text.all { it in '0'..'9' || it in 'a'..'f' }

        /** The SHA-256 of [file], in hex, read in parts. */
        fun sha256(file: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val read = input.read(buffer)
                    if (read < 0) break
                    digest.update(buffer, 0, read)
                }
            }
            return digest.digest().joinToString("") { "%02x".format(it) }
        }

        private fun readOrNull(file: File): ByteArray? =
            try {
                file.readBytes()
            } catch (error: IOException) {
                null
            }

        /** Writes [text] to [file] whole: a reader never sees half of it. */
        private fun write(file: File, text: String) {
            file.parentFile?.mkdirs()
            val partial = File(file.parentFile, "${file.name}.partial")
            partial.writeText(text)
            if (!partial.renameTo(file)) {
                partial.delete()
                throw IOException("Could not write ${file.name}.")
            }
        }

        internal fun PlatformUiPackageInfo.toMap(): Map<String, Any> =
            mapOf(
                "nshAppId" to nshAppId,
                "version" to version,
                "build" to build,
                "hostApi" to mapOf("major" to hostApiMajor, "minor" to hostApiMinor),
                "nshVersion" to nshVersion,
                "sha256" to sha256,
                "size" to size,
                "keyId" to keyId,
            )
    }
}
