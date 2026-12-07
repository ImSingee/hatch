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
}

/**
 * The checks a host makes once the instance's trust store opened the package, which checked its signature,
 * release key, revocations, build and runtime: that it is the platform UI the instance described, built for a
 * contract the host serves.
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
     * from it, [hostMajors] the contract majors the host serves.
     */
    fun refusal(
        verifiedId: String,
        verifiedVersion: String,
        described: PlatformUiPackageInfo,
        hostMajors: IntRange,
    ): PlatformUiRefusal? {
        if (verifiedId != PlatformUiPackageInfo.NSH_APP_ID) return PlatformUiRefusal.NotThePlatformUi(verifiedId)
        if (verifiedVersion != described.version) return PlatformUiRefusal.VersionMismatch
        val (major, minor) = hostApi(verifiedVersion) ?: return PlatformUiRefusal.UnreadableVersion
        if (major != described.hostApiMajor || minor != described.hostApiMinor) return PlatformUiRefusal.UnreadableVersion
        if (major !in hostMajors) return PlatformUiRefusal.UnsupportedContract(major)
        return null
    }
}

/** A hasher for a stream that carries no bytes. */
internal object NoHasher : PackageHasher {
    override fun update(data: ByteArray) {}

    override fun hexDigest(): String = ""
}
