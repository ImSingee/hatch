package dev.hatch.app.core

import java.io.File

/**
 * Opens an App's signed package, from the cache when it holds the live
 * build. The trust store can refuse a cached package it took before: its
 * release key was revoked since, or the store accepted a newer build. Such a
 * package is discarded and the live one is downloaded and opened at once,
 * once, so the open still succeeds (after a revocation the platform serves the
 * package re-signed with its new key). A package just downloaded that is
 * refused is discarded and the open fails: it is not fetched again.
 *
 * Only a refusal ([PackageRefusedException], which `open` throws when the trust
 * store refuses the file) replaces the cache; any other failure, such as the
 * trust material not arriving, fails the open and keeps the cached package.
 */
object PackageLoad {
    /** [downloaded] is what the download reported, null when the cache opened. */
    data class Opened<P, I>(val pkg: P, val downloaded: I?)

    fun <P, I> open(
        cached: File?,
        download: () -> Pair<File, I>,
        open: (File) -> P,
        discard: (File) -> Unit,
    ): Opened<P, I> {
        if (cached != null) {
            try {
                return Opened(open(cached), null)
            } catch (error: PackageRefusedException) {
                discard(cached)
            }
        }
        val (file, info) = download()
        try {
            return Opened(open(file), info)
        } catch (error: PackageRefusedException) {
            discard(file)
            throw error
        }
    }
}

/** The trust store refused a package: its signature, its release key (revoked) or its build. */
class PackageRefusedException(message: String) : Exception(message)
