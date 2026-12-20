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

    override fun loadRecords(): ByteArray? = runCatching { records.readFully() }.getOrNull()

    override fun saveRecords(data: ByteArray) {
        directory.mkdirs()
        val stream = records.startWrite()
        try {
            stream.write(data)
            records.finishWrite(stream)
        } catch (error: Exception) {
            records.failWrite(stream)
            Log.e(TAG, "cannot save the instances", error)
        }
    }

    /** One file and one key per instance, both named by its origin's SHA-256. */
    private fun file(origin: String) = AtomicFile(File(tokens, "${InstanceKeys.of(origin)}.bin"))

    private fun alias(origin: String) = "instance-session-${InstanceKeys.of(origin)}"

    override fun token(origin: String): String? {
        val keystore = keystore ?: return null
        val bytes = runCatching { file(origin).readFully() }.getOrNull() ?: return null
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

    override fun setToken(token: String?, origin: String) {
        val file = file(origin)
        file.delete()
        val keystore = keystore ?: return
        if (token == null) {
            runCatching { keystore.deleteEntry(alias(origin)) }
            return
        }
        try {
            val key = keystore.getKey(alias(origin), null) as? SecretKey ?: newKey(alias(origin))
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, key)
            cipher.updateAAD(origin.toByteArray())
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
            check(token(origin) == token) { "the saved session does not read back" }
        } catch (error: Exception) {
            Log.e(TAG, "cannot keep a session", error)
            file.delete()
        }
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
