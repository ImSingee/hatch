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

    /** Its signed header declares no capabilities, which NSH reads as everything. */
    data object UndeclaredCapabilities : PlatformUiRefusal()

    /** It declares a capability the host's grant does not allow, at [path] (`fs.read`, `webview`). */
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
        hostGrant: Map<String, Any?>,
    ): PlatformUiRefusal? {
        if (verifiedId != PlatformUiPackageInfo.NSH_APP_ID) return PlatformUiRefusal.NotThePlatformUi(verifiedId)
        if (verifiedVersion != described.version) return PlatformUiRefusal.VersionMismatch
        val (major, minor) = hostApi(verifiedVersion) ?: return PlatformUiRefusal.UnreadableVersion
        if (major != described.hostApiMajor || minor != described.hostApiMinor) return PlatformUiRefusal.UnreadableVersion
        if (major !in hostMajors) return PlatformUiRefusal.UnsupportedContract(major)
        val declared = declaredCapabilities(pkg) ?: return PlatformUiRefusal.UndeclaredCapabilities
        return grantExcess(declared, hostGrant)?.let { PlatformUiRefusal.ExceedsGrant(it) }
    }

    /**
     * The capabilities a package's header declares, or null when it has none or the header is unreadable. The
     * header is read without checking its signature: pass only bytes the trust store verified, whose signature
     * covers it.
     */
    fun declaredCapabilities(pkg: ByteArray): Any? {
        // `NSHP`, format 1 (u16 LE), 2 reserved bytes, the header's length (u32 LE), the header (JSON), the
        // files, a 64-byte signature.
        if (pkg.size < 12 || pkg.copyOfRange(0, 4).toString(Charsets.US_ASCII) != "NSHP") return null
        if (pkg[4].toInt() != 1 || pkg[5].toInt() != 0) return null
        val length =
            (pkg[8].toLong() and 0xff) or ((pkg[9].toLong() and 0xff) shl 8) or
                ((pkg[10].toLong() and 0xff) shl 16) or ((pkg[11].toLong() and 0xff) shl 24)
        if (length > (16L shl 20) || 12 + length > pkg.size - 64L) return null
        val header =
            runCatching { Json.parse(String(pkg, 12, length.toInt(), Charsets.UTF_8)) }.getOrNull() as? Map<*, *>
                ?: return null
        return header["capabilities"]
    }

    /**
     * The first thing [declared] allows that [grant] does not, as a path (`fs.read`, `webview`), or null when
     * [grant] covers it. Read as `scripts/grant.ts` reads it: a section grants by being there, even empty; inside
     * one an absent leaf is `false` or `[]`; a list is covered item by item or by a `*` in the grant's; anything
     * else must be equal. A declaration that is not an object allows everything.
     */
    fun grantExcess(declared: Any?, grant: Any?, at: String = ""): String? {
        val here = at.ifEmpty { "capabilities" }
        if (declared is Map<*, *>) {
            if (grant !is Map<*, *>) return here
            for (key in declared.keys.map { it.toString() }.sorted()) {
                grantExcess(declared[key], grant[key], if (at.isEmpty()) key else "$at.$key")?.let { return it }
            }
            return null
        }
        if (at.isEmpty()) return here
        if (declared == null || declared == false || (declared is List<*> && declared.isEmpty())) return null
        if (declared is List<*>) {
            if (grant !is List<*>) return here
            if ("*" in grant) return null
            val allowed = grant.map(Json::stringify).toSet()
            return if (declared.all { Json.stringify(it) in allowed }) null else here
        }
        if (declared is Number && grant is Number && declared !is Boolean) {
            return if (declared.toDouble() == grant.toDouble()) null else here
        }
        return if (declared == grant) null else here
    }
}

/** A hasher for a stream that carries no bytes. */
internal object NoHasher : PackageHasher {
    override fun update(data: ByteArray) {}

    override fun hexDigest(): String = ""
}
