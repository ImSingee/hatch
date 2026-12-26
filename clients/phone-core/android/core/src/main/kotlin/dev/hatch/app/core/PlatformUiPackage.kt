package dev.hatch.app.core

/**
 * `PlatformUiPackage`, the first message of `ServerService.GetPlatformUiPackage`: the platform UI package the
 * instance serves (`docs/platform-ui-host.md`, "The instance's package").
 */
data class PlatformUiPackageInfo(
    val nshAppId: String,
    /** `<release>+hostapi.<major>.<minor>.<commit>`; the package header signs it. */
    val version: String,
    val build: Int,
    /** The host contract it was built for: it runs on a host that serves [hostApiMajor]. */
    val hostApiMajor: Int,
    val hostApiMinor: Int,
    val nshVersion: String,
    val sha256: String,
    val size: Int,
    val keyId: String,
) {
    companion object {
        /** The id of the platform UI, built-in and served: no App's package has it. */
        const val NSH_APP_ID = "dev.hatch.app.platform-ui"

        private fun int(value: Any?): Int? = (value as? Number)?.toInt()

        fun parse(map: Map<*, *>): PlatformUiPackageInfo? {
            val hostApi = map["hostApi"] as? Map<*, *>
            return PlatformUiPackageInfo(
                nshAppId = map["nshAppId"] as? String ?: return null,
                version = map["version"] as? String ?: return null,
                build = int(map["build"]) ?: return null,
                hostApiMajor = int(hostApi?.get("major")) ?: return null,
                hostApiMinor = int(hostApi?.get("minor")) ?: 0,
                nshVersion = map["nshVersion"] as? String ?: "",
                sha256 = (map["sha256"] as? String ?: return null).lowercase(),
                size = int(map["size"]) ?: return null,
                keyId = map["keyId"] as? String ?: "",
            )
        }
    }
}

/** Why a host runs its built-in platform UI instead of a package the trust store verified. */
sealed class PlatformUiRefusal {
    /** The verified package is not the platform UI. */
    data class NotThePlatformUi(val id: String) : PlatformUiRefusal()

    /** Its signed version is not the one the instance described. */
    data object VersionMismatch : PlatformUiRefusal()

    /** Its signed version names no host contract (or another than described). */
    data object UnreadableVersion : PlatformUiRefusal()

    /** The host does not serve the contract major it needs. */
    data class UnsupportedContract(val major: Int) : PlatformUiRefusal()

    /** Its header is not plain JSON ([StrictJson]), or the bytes are no package. */
    data object UnreadableHeader : PlatformUiRefusal()

    /** Its header has a key twice, at [path]: readers keep either copy. */
    data class DuplicateKey(val path: String) : PlatformUiRefusal()

    /** Its signed header declares no capabilities, which NSH reads as everything. */
    data object UndeclaredCapabilities : PlatformUiRefusal()

    /**
     * It declares a capability the host's grant does not allow, at [path] (`fs.read`, `openUrl.schemes`), or one
     * NSH 0.11.0 would not read whole.
     */
    data class ExceedsGrant(val path: String) : PlatformUiRefusal()
}

/**
 * The checks a host makes once the instance's trust store opened the package, which checked its signature,
 * release key, revocations, build and runtime: that it is the platform UI the instance described, built for a
 * contract the host serves, declaring no more than the host grants it.
 */
object PlatformUiCheck {
    private val VERSION =
        // ASCII classes only: Android's regex engine reads `\d` as any Unicode digit.
        Regex("""^([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)\+hostapi\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.([0-9a-f]{12}|dev)$""")

    /** The host contract (major to minor) a platform UI version names, or null. */
    fun hostApi(version: String): Pair<Int, Int>? {
        val match = VERSION.matchEntire(version) ?: return null
        return match.groupValues[2].toInt() to match.groupValues[3].toInt()
    }

    /**
     * Null when the host may start the package: [verifiedId] and [verifiedVersion] are what the trust store read
     * from it, [pkg] the very bytes it verified, [hostMajors] the contract majors the host serves and [hostGrant]
     * the grant the host runs the platform UI under (its built-in copy's `nsh.json` `capabilities`).
     */
    fun refusal(
        verifiedId: String,
        verifiedVersion: String,
        described: PlatformUiPackageInfo,
        hostMajors: IntRange,
        pkg: ByteArray,
        hostGrant: PlatformUiGrant,
    ): PlatformUiRefusal? {
        if (verifiedId != PlatformUiPackageInfo.NSH_APP_ID) return PlatformUiRefusal.NotThePlatformUi(verifiedId)
        if (verifiedVersion != described.version) return PlatformUiRefusal.VersionMismatch
        val (major, minor) = hostApi(verifiedVersion) ?: return PlatformUiRefusal.UnreadableVersion
        if (major != described.hostApiMajor || minor != described.hostApiMinor) return PlatformUiRefusal.UnreadableVersion
        if (major !in hostMajors) return PlatformUiRefusal.UnsupportedContract(major)
        return when (val declared = declaredCapabilities(pkg)) {
            is DeclaredCapabilities.Refused -> declared.refusal
            is DeclaredCapabilities.Read -> grantExcess(declared.capabilities, hostGrant)?.let { PlatformUiRefusal.ExceedsGrant(it) }
        }
    }

    /** What a package's header declares: its capabilities, or why there are none to read. */
    sealed interface DeclaredCapabilities {
        data class Read(val capabilities: StrictJson) : DeclaredCapabilities

        data class Refused(val refusal: PlatformUiRefusal) : DeclaredCapabilities
    }

    /**
     * The capabilities a package's header declares, read strictly ([StrictJson]). The header
     * is read without checking its signature: pass only bytes the trust store verified, whose signature covers it.
     */
    fun declaredCapabilities(pkg: ByteArray): DeclaredCapabilities {
        // `NSHP`, format 2 (u16 LE), 2 reserved bytes, the header's length (u32 LE), the header (UTF-8 JSON), the
        // files, a 64-byte signature.
        val unreadable = DeclaredCapabilities.Refused(PlatformUiRefusal.UnreadableHeader)
        if (pkg.size < 12 || pkg.copyOfRange(0, 4).toString(Charsets.US_ASCII) != "NSHP") return unreadable
        if (pkg[4].toInt() != 2 || pkg[5].toInt() != 0) return unreadable
        val length =
            (pkg[8].toLong() and 0xff) or ((pkg[9].toLong() and 0xff) shl 8) or
                ((pkg[10].toLong() and 0xff) shl 16) or ((pkg[11].toLong() and 0xff) shl 24)
        if (length > (16L shl 20) || 12 + length > pkg.size - 64L) return unreadable
        return capabilitiesOfHeader(pkg.copyOfRange(12, 12 + length.toInt()))
    }

    /** [declaredCapabilities] for a header's JSON. */
    fun capabilitiesOfHeader(header: ByteArray): DeclaredCapabilities {
        val value =
            try {
                StrictJson.read(header)
            } catch (failure: StrictJson.Failure) {
                val refusal = failure.duplicate?.let { PlatformUiRefusal.DuplicateKey(it) } ?: PlatformUiRefusal.UnreadableHeader
                return DeclaredCapabilities.Refused(refusal)
            }
        val obj = value as? StrictJson.Obj ?: return DeclaredCapabilities.Refused(PlatformUiRefusal.UnreadableHeader)
        return obj["capabilities"]?.let { DeclaredCapabilities.Read(it) }
            ?: DeclaredCapabilities.Refused(PlatformUiRefusal.UndeclaredCapabilities)
    }

    /**
     * The first thing [declared] allows that [grant] does not, as a path (`openUrl.schemes`, `windows.max`), or null
     * when [grant] covers all of it ([PlatformUiGrant]).
     */
    fun grantExcess(declared: StrictJson, grant: PlatformUiGrant): String? =
        try {
            PlatformUiGrant.read(declared).excessOver(grant)
        } catch (refused: PlatformUiGrant.Refused) {
            refused.path
        }
}

/** A hasher for a stream that carries no bytes. */
internal object NoHasher : PackageHasher {
    override fun update(data: ByteArray) {}

    override fun hexDigest(): String = ""
}
