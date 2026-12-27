package dev.hatch.app.core

import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.UUID

/**
 * What Apps save on this device: per instance, then per account
 * (`<instance>/accounts/<account key>/storage/<App id>`), so an account never
 * opens what another one saved, even if deleting it failed. Signing out
 * deletes every account's App storage for the instance.
 */
object AppStorage {
    private const val ACCOUNTS = "accounts"
    private const val FORGOTTEN = "accounts-forgotten-"

    /** Where `account`'s Apps keep their storage on this instance. */
    fun accountDirectory(instanceDirectory: File, accountKey: String): File =
        File(instanceDirectory, "$ACCOUNTS/$accountKey")

    /** A directory name for an account id (SHA-256, hex): any id, never a path. */
    fun accountKey(accountId: String): String =
        MessageDigest.getInstance("SHA-256").digest(accountId.toByteArray()).joinToString("") { "%02x".format(it) }

    /** Writes [file] whole, or leaves the one that is there: a temporary file, then a rename. Throws [java.io.IOException]. */
    fun write(file: File, data: ByteArray) {
        val directory = file.parentFile
        directory.mkdirs()
        val temporary = File.createTempFile(file.nameWithoutExtension, ".tmp", directory)
        try {
            FileOutputStream(temporary).use {
                it.write(data)
                // The new name must not reach the disk before what is in it.
                it.fd.sync()
            }
            Files.move(temporary.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        } finally {
            temporary.delete()
        }
    }

    /** Deletes what Apps saved for the instance; false when some of it is still there. */
    @Synchronized
    fun forget(instanceDirectory: File): Boolean = moveAside(instanceDirectory) && deleteForgotten(instanceDirectory)

    /**
     * Moves what Apps saved for the instance, every account's, out of the
     * way in one rename, so no account opens it: what a sign-out does before
     * the session is forgotten. Deleting it ([deleteForgotten]) can take long
     * and comes later. Only when the rename fails is it deleted here. False
     * when some of it is still where an account opens it.
     */
    @Synchronized
    fun moveAside(instanceDirectory: File): Boolean {
        val accounts = File(instanceDirectory, ACCOUNTS)
        if (!accounts.exists()) return true
        if (!accounts.renameTo(File(instanceDirectory, "$FORGOTTEN${UUID.randomUUID()}"))) accounts.deleteRecursively()
        return !accounts.exists()
    }

    /**
     * Deletes what sign-outs moved aside: no account opens it, and a launch
     * calls this so what a sign-out did not delete (it failed, or the app
     * stopped first) does not wait for the next one. False when some is left.
     * Not synchronized with [moveAside], so a long deletion never holds up a
     * sign-out: each works on directories the other does not touch.
     */
    fun deleteForgotten(instanceDirectory: File): Boolean {
        if (!instanceDirectory.exists()) return true
        // A directory it cannot list may still hold what was moved away.
        val forgotten = instanceDirectory.listFiles { file -> file.name.startsWith(FORGOTTEN) } ?: return false
        forgotten.forEach { it.deleteRecursively() }
        val left = instanceDirectory.listFiles { file -> file.name.startsWith(FORGOTTEN) } ?: return false
        return left.isEmpty()
    }
}
