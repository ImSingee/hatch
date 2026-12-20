package dev.hatch.client

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Log
import dev.hatch.shell.InstanceKeys
import dev.hatch.shell.InstanceStorage
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The saved instances: their list in the app's files, each session's token
 * encrypted with a key of its own in the Android Keystore, which never
 * leaves this device. A token whose key is gone or that no longer decrypts
 * reads as none: the user signs in again.
 */
class KeystoreStorage(private val directory: File) : InstanceStorage {
    private val records = AtomicFile(File(directory, "instances.json"))
    private val tokens = File(directory, "sessions")
    private val keystore: KeyStore? =
        runCatching { KeyStore.getInstance(KEYSTORE).apply { load(null) } }
            .onFailure { Log.e(TAG, "no Android Keystore: sessions are not kept", it) }
            .getOrNull()

    /** AtomicFile's backup, restored over the list when a write was cut short. */
    private val backup = File(directory, "instances.json.bak")

    /** None until a list was saved; one that is there and cannot be read throws. */
    override fun loadRecords(): ByteArray? =
        if (records.baseFile.exists() || backup.exists()) records.readFully() else null

    /** Renames the list (and its backup) to `instances.unreadable-<time>.json`, kept for whoever looks into it. */
    override fun setAsideRecords(): Boolean {
        val aside = "instances.unreadable-${System.currentTimeMillis()}.json"
        for ((file, name) in listOf(records.baseFile to aside, backup to "$aside.bak")) {
            if (file.exists() && !file.renameTo(File(directory, name))) {
                Log.e(TAG, "cannot set the unreadable instance list aside: not saving over it")
                return false
            }
        }
        return true
    }

    override fun saveRecords(data: ByteArray): Boolean {
        var stream: java.io.FileOutputStream? = null
        return try {
            directory.mkdirs()
            stream = records.startWrite()
            stream.write(data)
            records.finishWrite(stream)
            true
        } catch (error: Exception) {
            // A full disk, say: the list on the device stays as it was.
            stream?.let(records::failWrite)
            Log.e(TAG, "cannot save the instances", error)
            false
        }
    }

    /**
     * One key per instance, named by its origin's SHA-256, and a file for its
     * session and one for a session it replaced that the instance has not
     * revoked yet.
     */
    private fun file(origin: String, slot: Slot) = AtomicFile(File(tokens, "${InstanceKeys.of(origin)}${slot.suffix}"))

    private enum class Slot(val suffix: String) {
        Current(".bin"),
        Retired(".retired.bin"),
    }

    private fun alias(origin: String) = "instance-session-${InstanceKeys.of(origin)}"

    override fun token(origin: String): String? = read(origin, Slot.Current)

    override fun setToken(token: String?, origin: String) = write(token, origin, Slot.Current)

    override fun retired(origin: String): String? = read(origin, Slot.Retired)

    override fun setRetired(token: String?, origin: String) = write(token, origin, Slot.Retired)

    private fun read(origin: String, slot: Slot): String? {
        val keystore = keystore ?: return null
        val bytes = runCatching { file(origin, slot).readFully() }.getOrNull() ?: return null
        return try {
            val key = keystore.getKey(alias(origin), null) as? SecretKey ?: return null
            if (bytes.size <= IV_BYTES) return null
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, bytes, 0, IV_BYTES))
            // The origin is the associated data: a file moved to another instance's name does not decrypt.
            cipher.updateAAD(origin.toByteArray())
            String(cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES))
        } catch (error: Exception) {
            Log.w(TAG, "a saved session does not decrypt: signed out", error)
            null
        }
    }

    private fun write(token: String?, origin: String, slot: Slot) {
        val file = file(origin, slot)
        file.delete()
        val keystore = keystore ?: return
        if (token == null) {
            // The key goes with the instance's last session.
            if (Slot.entries.none { file(origin, it).baseFile.exists() }) runCatching { keystore.deleteEntry(alias(origin)) }
            return
        }
        try {
            val (cipher, carried) = sealer(keystore, origin, slot)
            val sealed = cipher.doFinal(token.toByteArray())
            val iv = cipher.iv
            check(iv.size == IV_BYTES) { "unexpected IV of ${iv.size} bytes" }
            tokens.mkdirs()
            val stream = file.startWrite()
            try {
                stream.write(iv)
                stream.write(sealed)
                file.finishWrite(stream)
            } catch (error: Exception) {
                file.failWrite(stream)
                throw error
            }
            // Kept only if it reads back: the host gives back a session it cannot keep.
            check(read(origin, slot) == token) { "the saved session does not read back" }
            for ((other, kept) in carried) write(kept, origin, other)
        } catch (error: Exception) {
            Log.e(TAG, "cannot keep a session", error)
            file.delete()
        }
    }

    /**
     * A cipher that seals with the instance's key. A key the Keystore cannot
     * read or seal with would refuse every session from now on: it is
     * replaced, and the other sessions it still decrypts are carried over to
     * the new one (written back after this one); those it does not are gone.
     */
    private fun sealer(keystore: KeyStore, origin: String, slot: Slot): Pair<Cipher, Map<Slot, String>> {
        val alias = alias(origin)
        try {
            return seal(keystore.getKey(alias, null) as? SecretKey ?: newKey(alias), origin) to emptyMap()
        } catch (error: Exception) {
            Log.w(TAG, "the instance's key cannot seal a session: replacing it", error)
        }
        val carried = mutableMapOf<Slot, String>()
        for (other in Slot.entries.filter { it != slot }) {
            read(origin, other)?.let { carried[other] = it }
            file(origin, other).delete()
        }
        runCatching { keystore.deleteEntry(alias) }
        return seal(newKey(alias), origin) to carried
    }

    private fun seal(key: SecretKey, origin: String): Cipher =
        Cipher.getInstance(TRANSFORMATION).apply {
            init(Cipher.ENCRYPT_MODE, key)
            updateAAD(origin.toByteArray())
        }

    private fun newKey(alias: String): SecretKey {
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build()
        )
        return generator.generateKey()
    }

    private companion object {
        const val TAG = "HatchKeystore"
        const val KEYSTORE = "AndroidKeyStore"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_BYTES = 12
        const val TAG_BITS = 128
    }
}
