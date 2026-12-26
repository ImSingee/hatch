package dev.hatch.shell

import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.AppPackageInfo
import dev.hatch.app.core.AppScope
import dev.hatch.app.core.PackageRefusedException
import dev.hatch.app.core.PackageTooLargeException
import dev.hatch.app.core.PlatformClient
import dev.hatch.app.core.PlatformException
import dev.hatch.app.core.RuntimeTrust
import dev.hatch.app.core.TooLargePackages
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * Where an App's package and its description come from: the signed-in
 * instance (`AppService.GetApp`, `GetAppRuntimeTrust`, `GetAppPackage`).
 */
interface AppPackageSource {
    suspend fun describe(appId: String): AppDescription

    suspend fun runtimeTrust(): RuntimeTrust

    /** Writes the live package to [file], whole and matching its digest. */
    suspend fun download(appId: String, file: File): AppPackageInfo
}

/**
 * The signed packages of one instance's native Apps, verified in that
 * instance's one trust store ([InstanceTrust], which the platform UI's
 * packages use too) after its trust material was applied, and cached by App
 * and build under `directory/<App id>/<build>.nshpkg`. Only the live build
 * of an App is kept.
 *
 * Runs on one thread (the shell's), with the file and store work on [io].
 */
class AppPackages(
    private val directory: File,
    private val trust: InstanceTrust,
    private val io: CoroutineContext = Dispatchers.IO,
    /**
     * An open applied trust material that revokes more than the store did (a
     * newer revocation list, or a root the instance dropped): the platform
     * UI that runs from the same store is checked against it now.
     */
    private val trustChanged: () -> Unit = {},
) {
    /**
     * An opened package (the caller closes it), the description of the
     * deployment it came from, and what to check while it runs ([revoked]).
     */
    class Opened(val pkg: OpenedPackage, val app: AppDescription, val running: RunningPackage)

    private var removed = false
    private var underway = 0
    private var idle: CompletableDeferred<Unit>? = null

    /**
     * One load per App at a time, since a load prunes the App's directory
     * (an App and its widgets, or two placements of a widget, open it
     * together).
     */
    private val turns = mutableMapOf<String, Mutex>()

    /**
     * The live package of the App [appId] (described by `GetApp` as [app]),
     * opened in the trust store, and the description of the deployment it
     * came from. The id is the one the caller asked for: a description of
     * another App, an id that is not a plain one or a package signed for
     * another NSH app id never opens. Throws [AppOpenFailure], or
     * [CancellationException] once the caller was cancelled.
     */
    suspend fun open(appId: String, app: AppDescription, source: AppPackageSource): Opened {
        if (removed) throw AppOpenFailure.signedOut("The instance was removed.")
        // The id names a directory of the cache: it is checked before any path is made of it.
        if (!AppScope.isAppId(appId) || app.appId != appId) {
            throw AppOpenFailure(AppOpenFailure.NOT_FOUND, "The instance described another App.")
        }
        underway += 1
        try {
            val opened = turns.getOrPut(appId) { Mutex() }.withLock { load(appId, app, source) }
            // Stopped while it opened (the engine stopped, a sign-out): closed here, not handed to a
            // caller that will not run it.
            try {
                currentCoroutineContext().ensureActive()
            } catch (cancelled: CancellationException) {
                opened.pkg.close()
                throw cancelled
            }
            return opened
        } catch (failure: AppOpenFailure) {
            throw failure
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (refused: PackageRefusedException) {
            throw AppOpenFailure.refused(refused.message ?: "")
        } catch (gone: InstanceTrust.Removed) {
            throw AppOpenFailure.signedOut("The instance was removed.")
        } catch (error: Exception) {
            throw AppOpenFailure(AppOpenFailure.PACKAGE_UNAVAILABLE, error.toString(), (error as? PlatformException)?.publicCode)
        } finally {
            underway -= 1
            if (underway == 0) idle?.complete(Unit)
        }
    }

    private suspend fun ensure() {
        currentCoroutineContext().ensureActive()
        if (removed) throw AppOpenFailure.signedOut("The instance was removed.")
    }

    private suspend fun load(appId: String, app: AppDescription, source: AppPackageSource): Opened {
        // A newer revocation list applies before any package opens.
        trust.refresh({ source.runtimeTrust() }) { material ->
            ensure()
            trust.apply(material, trustChanged)
        }
        ensure()
        val packages = File(directory, appId)
        val expected = nshAppId(appId)
        val cached = app.packageBuild?.let { File(packages, "$it.nshpkg") }?.takeIf { withContext(io) { it.isFile } }

        // A package signed for another App (or the platform UI) would run with this App's scope.
        fun signedFor(opened: OpenedPackage) {
            if (opened.id == expected) return
            opened.close()
            throw PackageRefusedException("package signed for `${opened.id}`, not `$expected`")
        }

        suspend fun open(file: File, app: AppDescription): Opened {
            ensure()
            val sha256 = withContext(io) { PlatformUiPackages.sha256(file) }
            // Read in a copy of the store first: the store records the build of
            // what it opens, and another identity's build must not land there.
            trust.probe(file).also(::signedFor).close()
            ensure()
            val opened = trust.open(file).also(::signedFor)
            return Opened(opened, app, RunningPackage(appId, opened.build.toInt(), sha256))
        }

        // A cached package the store refuses now (its key was revoked, a
        // newer build was accepted) is replaced by the live one, once.
        if (cached != null) {
            try {
                return open(cached, app)
            } catch (refused: PackageRefusedException) {
                withContext(io) { cached.delete() }
            }
        }
        // A build too large for this app is not downloaded again for each open.
        if (withContext(io) { TooLargePackages.refused(packages, app.packageBuild) }) throw tooLarge()
        val (file, live) =
            try {
                download(appId, app, packages, source)
            } catch (large: PackageTooLargeException) {
                withContext(NonCancellable + io) { TooLargePackages.record(packages, large.info) }
                throw tooLarge()
            }
        val opened =
            try {
                open(file, live)
            } catch (refused: PackageRefusedException) {
                withContext(io) { file.delete() }
                throw refused
            }
        // Only a build that opened replaces the ones cached before it (and what an earlier download left;
        // loads of the App take turns, so no other is under way). Not cancellable and never failing the
        // open: the opened package passes to the caller, which closes it if the load was stopped meanwhile.
        // The way back from the IO dispatcher is not cancellable either (the outer turn keeps the caller's).
        withContext(NonCancellable) {
            withContext(io) {
                runCatching { for (old in packages.listFiles().orEmpty()) if (old.name != file.name) old.delete() }
            }
        }
        return opened
    }

    private fun tooLarge() =
        AppOpenFailure(AppOpenFailure.INCOMPATIBLE_PACKAGE, "The App's package is larger than this app takes (${PlatformClient.MAX_PACKAGE / 1024 / 1024} MiB).")

    /** Downloads the live package of [appId] into its directory and describes its deployment. */
    private suspend fun download(
        appId: String,
        app: AppDescription,
        packages: File,
        source: AppPackageSource,
    ): Pair<File, AppDescription> {
        ensure()
        val target = File(packages, "download-${UUID.randomUUID()}.part")
        withContext(io) { if (!packages.isDirectory && !packages.mkdirs()) throw IOException("Could not make the App's directory.") }
        val kept =
            try {
                val downloaded = source.download(appId, target)
                ensure()
                val named = File(packages, "${downloaded.build}.nshpkg")
                withContext(io) {
                    named.delete()
                    if (!target.renameTo(named)) throw IOException("Could not keep the package.")
                }
                // The package is the live one: describe that deployment.
                if (downloaded.deploymentId == app.deploymentId) return named to app
                named to downloaded.deploymentId
            } finally {
                // Gone unless it was kept, even once the caller was cancelled.
                withContext(NonCancellable + io) { target.delete() }
            }
        val live = source.describe(appId)
        ensure()
        if (live.appId != appId || live.deploymentId != kept.second) {
            throw AppOpenFailure(AppOpenFailure.PACKAGE_UNAVAILABLE, "The App changed while it opened. Try again.")
        }
        // The deployment that replaced the one described may have no native build to run any more.
        if (AppOpenFailure.runtime(live) != "native") {
            throw AppOpenFailure(AppOpenFailure.PACKAGE_UNAVAILABLE, "The App changed while it opened. Try again.")
        }
        return kept.first to live
    }

    /**
     * Whether the trust store, as it stands on this device, revokes the
     * package a session runs. The builds accepted since do not count: a newer
     * one does not stop it. A package that cannot be checked (its file went
     * with a newer build or was replaced by one signed again, the store
     * failed) counts as revoked, as the platform UI's does. [revocations]: the list just applied, which the
     * store may have taken without keeping it.
     */
    suspend fun revoked(running: RunningPackage, revocations: String? = null): Boolean {
        if (removed || !AppScope.isAppId(running.appId)) return true
        val file = File(File(directory, running.appId), "${running.build}.nshpkg")
        return try {
            if (withContext(io) { PlatformUiPackages.sha256(file) } != running.sha256) return true
            val opened = trust.probe(file, acceptedBuilds = false, revocations = revocations)
            opened.close()
            opened.id != nshAppId(running.appId)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            true
        }
    }

    /**
     * Ends every load (it fails at its next step), waits for them, then
     * deletes the cache: nothing is written for the instance afterwards.
     */
    suspend fun remove() {
        removed = true
        while (underway > 0) {
            val waiting = idle?.takeIf { !it.isCompleted } ?: CompletableDeferred<Unit>().also { idle = it }
            waiting.await()
        }
        withContext(io) { if (!directory.deleteRecursively()) throw IOException("Some of the Apps' packages are still on the device.") }
    }

    companion object {
        /**
         * The NSH app id a Hatch App's packages are signed for: the App id
         * with every character but `[a-wyz0-9]` written as `x` and two hex
         * digits, so the mapping is reversible (`src/app-native-config.ts`).
         */
        fun nshAppId(appId: String): String {
            val encoded = StringBuilder()
            for (char in appId) {
                if (char in 'a'..'w' || char == 'y' || char == 'z' || char in '0'..'9') {
                    encoded.append(char)
                } else {
                    for (byte in char.toString().toByteArray()) encoded.append("x%02x".format(byte.toInt() and 0xff))
                }
            }
            return "dev.hatch.app.$encoded"
        }
    }
}
