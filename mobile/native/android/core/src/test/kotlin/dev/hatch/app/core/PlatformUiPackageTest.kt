package dev.hatch.app.core

import java.util.Base64
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The instance's platform UI package as a host reads and checks it (`docs/platform-ui-host.md`). */
class PlatformUiPackageTest {
    private val version = "0.1.0+hostapi.1.1.30741956de20"

    private fun frame(value: Map<String, Any?>, end: Boolean = false): ByteArray {
        val out = PlatformClient.envelope(Json.stringify(value).toByteArray())
        if (end) out[0] = 2
        return out
    }

    private fun description(bytes: ByteArray, size: Int? = null): Map<String, Any?> =
        mapOf(
            "nshAppId" to PlatformUiPackageInfo.NSH_APP_ID,
            "version" to version,
            "build" to 3,
            "hostApi" to mapOf("major" to 1, "minor" to 1),
            "commit" to "30741956de20bfd3f603085a9257ad08589096b5",
            "nshVersion" to "0.7.0",
            "sha256" to SumHasher().also { it.update(bytes) }.hexDigest(),
            "size" to (size ?: bytes.size),
            "keyId" to "0123456789abcdef",
            "bytecode" to true,
        )

    @Test
    fun readsThePackageAndItsDescriptionAlone() {
        val bytes = ByteArray(700) { (it % 241).toByte() }
        val encoder = Base64.getEncoder()
        val body =
            frame(mapOf("package" to description(bytes))) +
                frame(mapOf("chunk" to encoder.encodeToString(bytes.copyOfRange(0, 300)))) +
                frame(mapOf("chunk" to encoder.encodeToString(bytes.copyOfRange(300, bytes.size)))) +
                frame(emptyMap(), end = true)
        val (info, data) = PlatformClient.readPlatformUiPackage(body, SumHasher())
        assertTrue(bytes.contentEquals(data))
        assertEquals(3, info.build)
        assertEquals(1 to 1, info.hostApiMajor to info.hostApiMinor)
        assertEquals(version, info.version)

        // A truncated download is refused.
        val short =
            frame(mapOf("package" to description(bytes, size = bytes.size + 1))) +
                frame(mapOf("chunk" to encoder.encodeToString(bytes))) +
                frame(emptyMap(), end = true)
        assertFailsWith<PlatformException> { PlatformClient.readPlatformUiPackage(short, SumHasher()) }

        // `description_only`: the description, and no bytes.
        val alone = frame(mapOf("package" to description(bytes))) + frame(emptyMap(), end = true)
        val (only, none) = PlatformClient.readStream(alone, NoHasher, PlatformUiPackageInfo::parse, null)
        assertEquals(info, only)
        assertEquals(0, none.size)
        assertFailsWith<PlatformException> {
            PlatformClient.readStream(body, NoHasher, PlatformUiPackageInfo::parse, null)
        }
    }

    @Test
    fun anInstanceWithoutThePackageSaysSo() {
        val body =
            frame(
                mapOf(
                    "error" to
                        mapOf(
                            "code" to "failed_precondition",
                            "message" to "This instance was built without the platform UI package.",
                            "details" to listOf(mapOf("debug" to mapOf("code" to "PLATFORM_UI_UNAVAILABLE"))),
                        )
                ),
                end = true,
            )
        val error = assertFailsWith<PlatformException> { PlatformClient.readPlatformUiPackage(body, SumHasher()) }
        assertEquals("PLATFORM_UI_UNAVAILABLE", error.publicCode)
    }

    @Test
    fun startsOnlyThePlatformUiItWasDescribedOnAContractTheHostServes() {
        val info = PlatformUiPackageInfo.parse(description(byteArrayOf(1)))!!
        fun refusal(id: String = PlatformUiPackageInfo.NSH_APP_ID, signed: String = version, hosts: IntRange = 1..1) =
            PlatformUiCheck.refusal(id, signed, info, hosts)
        assertNull(refusal())
        assertNull(refusal(hosts = 1..2))
        // An App's package, though the same root signed it.
        assertEquals(PlatformUiRefusal.NotThePlatformUi("dev.hatch.app.notes"), refusal(id = "dev.hatch.app.notes"))
        // Another version than described (an older cached copy, say).
        assertEquals(PlatformUiRefusal.VersionMismatch, refusal(signed = "0.1.0+hostapi.1.0.30741956de20"))
        // A host that serves only contract 2.
        assertEquals(PlatformUiRefusal.UnsupportedContract(1), refusal(hosts = 2..2))
    }

    @Test
    fun readsTheHostContractASignedVersionNames() {
        assertEquals(1 to 1, PlatformUiCheck.hostApi(version))
        assertEquals(2 to 0, PlatformUiCheck.hostApi("1.2.0-rc.1+hostapi.2.0.dev"))
        for (other in
            listOf(
                "1.0.0",
                "0.1.0+hostapi.1.1",
                "0.1.0+hostapi.01.1.30741956de20",
                "0.1.0+hostapi.1.1.30741956DE20",
                "0.1.0+hostapi.1.1.30741956de20.x",
                "v0.1.0+hostapi.1.1.dev",
                "0.1+hostapi.1.1.dev",
                // The same vectors as scripts/identity.ts and the Swift core read.
                "0.1.0-+hostapi.1.1.dev",
                "0.1.0-\u00e9+hostapi.1.1.dev",
                "0.1.0-rc_1+hostapi.1.1.dev",
                "1\u0301.1.0+hostapi.1.1.dev",
                "\u0660.1.0+hostapi.1.1.dev",
                "0.1.0+hostapi.\u0661.1.dev",
                "0.1.0+hostapi.1000000.1.dev",
                "0.1.0+hostapi.1.1.dev\n",
            )) {
            assertNull(PlatformUiCheck.hostApi(other), other)
        }
    }
}
