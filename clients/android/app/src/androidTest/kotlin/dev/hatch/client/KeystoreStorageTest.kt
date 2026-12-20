package dev.hatch.client

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.hatch.shell.InstanceKeys
import java.io.File
import java.io.IOException
import javax.crypto.KeyGenerator
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The sessions in the Android Keystore and the instance list on the
 * device: a replaced session outlives the current one's deletion, and a
 * list that is there but cannot be read is not taken for none.
 */
@RunWith(AndroidJUnit4::class)
class KeystoreStorageTest {
    private val directory =
        File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, "keystore-storage-test")
    private val origin = "https://storage-test.example.test"

    @After
    fun tearDown() {
        val storage = KeystoreStorage(directory)
        storage.setToken(null, origin)
        storage.setRetired(null, origin)
        directory.deleteRecursively()
    }

    @Test
    fun aReplacedSessionKeepsItsKeyUntilBothAreGone() {
        val storage = KeystoreStorage(directory)
        storage.setToken("token-1", origin)
        storage.setRetired("token-1", origin)
        storage.setToken("token-2", origin)
        assertEquals("token-2", storage.token(origin))
        assertEquals("token-1", storage.retired(origin))
        // Signed out while the old session waits: it still decrypts.
        storage.setToken(null, origin)
        assertNull(storage.token(origin))
        assertEquals("token-1", KeystoreStorage(directory).retired(origin))
        storage.setRetired(null, origin)
        assertNull(storage.retired(origin))
        assertEquals(emptyList(), File(directory, "sessions").list()!!.toList())
    }

    @Test
    fun aListThatCannotBeReadIsNotNone() {
        val storage = KeystoreStorage(directory)
        assertNull(storage.loadRecords())
        storage.saveRecords("{}".toByteArray())
        assertContentEquals("{}".toByteArray(), storage.loadRecords())
        File(directory, "instances.json").delete()
        File(directory, "instances.json").mkdirs()
        assertFailsWith<IOException> { storage.loadRecords() }
        // Set aside, it makes room for a new list and stays.
        assertTrue(storage.setAsideRecords())
        assertNull(storage.loadRecords())
        storage.saveRecords("{}".toByteArray())
        assertContentEquals("{}".toByteArray(), storage.loadRecords())
        assertEquals(1, directory.list()!!.count { it.startsWith("instances.unreadable-") })
    }

    @Test
    fun aKeyThatCannotSealIsReplaced() {
        val storage = KeystoreStorage(directory)
        storage.setToken("token-1", origin)
        storage.setRetired("token-0", origin)
        // The instance's key comes back unusable for sealing (the Keystore lost or restricted it):
        // played by a key that can only decrypt. The sessions sealed with the old key are gone.
        val alias = "instance-session-${InstanceKeys.of(origin)}"
        KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            .apply {
                init(
                    KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .build()
                )
            }
            .generateKey()
        assertNull(storage.token(origin))
        storage.setToken("token-2", origin)
        assertEquals("token-2", storage.token(origin))
        assertEquals(listOf("${InstanceKeys.of(origin)}.bin"), File(directory, "sessions").list()!!.toList())
        storage.setRetired("token-1", origin)
        assertEquals("token-1", KeystoreStorage(directory).retired(origin))
    }
}
