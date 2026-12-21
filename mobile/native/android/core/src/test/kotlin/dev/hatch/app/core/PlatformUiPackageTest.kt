package dev.hatch.app.core

import java.io.File
import java.util.Base64
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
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
                            "message" to "This instance has no usable platform UI package.",
                            "details" to listOf(mapOf("debug" to mapOf("code" to "PLATFORM_UI_UNAVAILABLE"))),
                        )
                ),
                end = true,
            )
        val error = assertFailsWith<PlatformException> { PlatformClient.readPlatformUiPackage(body, SumHasher()) }
        assertEquals("PLATFORM_UI_UNAVAILABLE", error.publicCode)
    }

    /**
     * A download reads no more than a package the host takes needs, whatever the instance sends, and a package
     * larger than that is refused even when the body fits.
     */
    @Test
    fun aDownloadReadsNoMoreThanThePackageTheHostTakes() {
        val bytes = ByteArray(1_000) { it.toByte() }
        val body =
            frame(mapOf("package" to description(bytes))) +
                frame(mapOf("chunk" to Base64.getEncoder().encodeToString(bytes))) +
                frame(emptyMap(), end = true)
        val sent = mutableListOf<HttpRequest>()
        val transport =
            object : HttpTransport {
                override fun send(request: HttpRequest): HttpResponse {
                    sent += request
                    return HttpResponse(200, body = body)
                }

                override fun lines(request: HttpRequest, deadlineMillis: Long, line: (String) -> Boolean) =
                    error("not streamed")
            }
        val client = PlatformClient("https://hatch.example.com", { "token" }, transport)
        assertTrue(bytes.contentEquals(client.downloadPlatformUi(SumHasher(), maxSize = 1_000).second))
        val limit = sent.single().maxBodyBytes
        assertTrue(limit >= body.size && limit < 1_000L * 2 + 64 * 1024, "limit $limit")
        assertFailsWith<PlatformException> { client.downloadPlatformUi(SumHasher(), maxSize = 999) }
    }

    /**
     * No answer is read unbounded: the platform's small JSON answers stop at
     * 1 MiB, an App's package at the largest package's stream, and any other
     * request (an App's own RPC and data answers) at the transport's default.
     */
    @Test
    fun everyAnswerIsReadUpToALimit() {
        val sent = mutableListOf<HttpRequest>()
        val transport =
            object : HttpTransport {
                override fun send(request: HttpRequest): HttpResponse {
                    sent += request
                    return HttpResponse(500, body = ByteArray(0))
                }

                override fun lines(request: HttpRequest, deadlineMillis: Long, line: (String) -> Boolean) =
                    error("not streamed")
            }
        val client = PlatformClient("https://hatch.example.com", { "token" }, transport)
        runCatching { client.backgroundAppMinutes() }
        runCatching { client.describePlatformUi() }
        assertEquals(listOf(PlatformClient.MAX_SMALL_BODY, PlatformClient.MAX_SMALL_BODY), sent.map { it.maxBodyBytes })
        sent.clear()
        runCatching { client.downloadPackage("app-1", File("unused"), SumHasher()) }
        assertEquals(PlatformClient.MAX_PACKAGE_STREAM, sent.single().maxBodyBytes)
        assertTrue(PlatformClient.MAX_PACKAGE_STREAM >= PlatformClient.MAX_PACKAGE * 4 / 3)
        assertTrue(HttpRequest("GET", "https://hatch.example.com").maxBodyBytes <= 64L * 1024 * 1024)
    }

    @Test
    fun startsOnlyThePlatformUiItWasDescribedOnAContractTheHostServes() {
        val info = PlatformUiPackageInfo.parse(description(byteArrayOf(1)))!!
        val grant = grant("platformUi")
        fun refusal(
            id: String = PlatformUiPackageInfo.NSH_APP_ID,
            signed: String = version,
            hosts: IntRange = 1..1,
            header: String = """{"app":{"id":"dev.hatch.app.platform-ui"},"capabilities":{"picker":true}}""",
        ) = PlatformUiCheck.refusal(id, signed, info, hosts, nshpkg(header), grant)
        assertNull(refusal())
        assertNull(refusal(hosts = 1..2))
        // An App's package, though the same root signed it.
        assertEquals(PlatformUiRefusal.NotThePlatformUi("dev.hatch.app.notes"), refusal(id = "dev.hatch.app.notes"))
        // Another version than described (an older cached copy, say).
        assertEquals(PlatformUiRefusal.VersionMismatch, refusal(signed = "0.1.0+hostapi.1.0.30741956de20"))
        // A host that serves only contract 2.
        assertEquals(PlatformUiRefusal.UnsupportedContract(1), refusal(hosts = 2..2))
        // Signed by the instance, declaring more than the host grants the platform UI.
        assertEquals(PlatformUiRefusal.ExceedsGrant("fs.read"), refusal(header = """{"capabilities":{"fs":{"read":["/"]}}}"""))
        assertEquals(PlatformUiRefusal.ExceedsGrant("openUrl.schemes"), refusal(header = """{"capabilities":{"openUrl":{}}}"""))
        assertEquals(
            PlatformUiRefusal.DuplicateKey("capabilities.clipboard"),
            refusal(header = """{"capabilities":{"clipboard":false,"clipboard":true}}"""),
        )
        // No declaration lets a package do anything; bytes that are no package say nothing.
        assertEquals(PlatformUiRefusal.UndeclaredCapabilities, refusal(header = """{"app":{}}"""))
        assertEquals(
            PlatformUiRefusal.UnreadableHeader,
            PlatformUiCheck.refusal(PlatformUiPackageInfo.NSH_APP_ID, version, info, 1..1, "not a package".toByteArray(), grant),
        )
        // The host's grant as it ships it, as JSON.
        assertNotNull(PlatformUiGrant.fromJson("""{"picker":true,"openUrl":{"schemes":["https"]}}""".toByteArray()))
        assertNull(PlatformUiGrant.fromJson("""{"picker":true,"picker":false}""".toByteArray()))
        assertNull(PlatformUiGrant.fromJson("""{"bluetooth":true}""".toByteArray()))
    }

    @Test
    fun readsCapabilitiesAsNshDoes() {
        val keys = VECTORS["keys"] as StrictJson.Obj
        assertEquals(
            PlatformUiGrant.KEYS,
            keys.members.associate { (key, names) -> key to (names as StrictJson.Arr).items.map { (it as StrictJson.Str).value } },
        )
        val cases = (VECTORS["capabilities"] as StrictJson.Arr).items
        assertTrue(cases.isNotEmpty())
        for (vector in cases.map { it as StrictJson.Obj }) {
            val grantName = (vector["grant"] as? StrictJson.Str)?.value ?: "platformUi"
            val declared = vector["declared"]!!
            assertEquals(
                (vector["excess"] as? StrictJson.Str)?.value,
                PlatformUiCheck.grantExcess(declared, grant(grantName)),
                "$declared against $grantName",
            )
        }
    }

    @Test
    fun refusesAHeaderThatIsNotPlainJsonOrHasAKeyTwice() {
        val grant = grant("platformUi")
        val headers = (VECTORS["headers"] as StrictJson.Arr).items
        assertTrue(headers.isNotEmpty())
        for (vector in headers.map { it as StrictJson.Obj }) {
            val header = (vector["header"] as StrictJson.Str).value
            val expected =
                when {
                    vector["duplicate"] != null -> "duplicate ${(vector["duplicate"] as StrictJson.Str).value}"
                    vector["unreadable"] != null -> "unreadable"
                    vector["undeclared"] != null -> "undeclared"
                    else -> "excess ${(vector["excess"] as? StrictJson.Str)?.value ?: "none"}"
                }
            val outcome =
                when (val read = PlatformUiCheck.declaredCapabilities(nshpkg(header))) {
                    is PlatformUiCheck.DeclaredCapabilities.Read ->
                        "excess ${PlatformUiCheck.grantExcess(read.capabilities, grant) ?: "none"}"
                    is PlatformUiCheck.DeclaredCapabilities.Refused ->
                        when (val refusal = read.refusal) {
                            is PlatformUiRefusal.DuplicateKey -> "duplicate ${refusal.path}"
                            PlatformUiRefusal.UnreadableHeader -> "unreadable"
                            PlatformUiRefusal.UndeclaredCapabilities -> "undeclared"
                            else -> refusal.toString()
                        }
                }
            assertEquals(expected, outcome, header)
        }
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

    companion object {
        /** `packages/hatch-platform-ui/grant-vectors.json`, which the TypeScript and Swift checks run too. */
        val VECTORS: StrictJson.Obj by lazy {
            val file =
                generateSequence(File("").absoluteFile) { it.parentFile }
                    .map { File(it, "packages/hatch-platform-ui/grant-vectors.json") }
                    .first { it.isFile }
            StrictJson.read(file.readBytes()) as StrictJson.Obj
        }

        fun grant(name: String): PlatformUiGrant = PlatformUiGrant.read((VECTORS["grants"] as StrictJson.Obj)[name]!!)

        /** A package laid out as NSH 0.7.0 writes one: `NSHP`, format 1, the header's length, the header, the files, a signature. */
        fun nshpkg(header: String): ByteArray {
            val json = header.toByteArray()
            val length = json.size
            val prefix =
                "NSHP".toByteArray() +
                    byteArrayOf(1, 0, 0, 0, length.toByte(), (length shr 8).toByte(), (length shr 16).toByte(), (length shr 24).toByte())
            return prefix + json + ByteArray(64)
        }
    }
}
