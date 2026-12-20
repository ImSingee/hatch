package dev.hatch.shell

import java.security.MessageDigest

/**
 * An instance's origin written as the URL standard writes one
 * (`new URL(value).origin`), the way the platform UI writes it
 * (`instanceOrigin` in `packages/hatch-platform-ui/app/host/contract.ts`):
 * lower case, no default port, an IPv4 address in dotted decimal and an
 * IPv6 address compressed. `https://127.1` and `https://127.0.0.1` are one
 * instance. `packages/hatch-platform-ui/origin-vectors.json` holds the cases
 * both sides run.
 *
 * Every request carries the session token, so only `https://` is taken, and
 * `http://` only on this device's loopback (`localhost`, `127.0.0.1`,
 * `[::1]`), where it never crosses a network.
 */
object InstanceOrigin {
    /** Loopback hosts as the standard writes them. */
    val LOOPBACK = setOf("localhost", "127.0.0.1", "[::1]")

    data class Parts(val scheme: String, val host: String, val port: Int)

    /**
     * The origin `value` names, or null when it is not `https://host[:port]`
     * (or `http://` on loopback) with nothing after it but an optional `/`.
     */
    fun normalize(value: String): String? {
        if (value.toByteArray().size > 300) return null
        val schemeEnd = value.indexOf("://")
        if (schemeEnd < 0) return null
        val scheme = value.substring(0, schemeEnd).lowercase()
        if (scheme != "https" && scheme != "http") return null
        if (value.any { it.code > 0x7f }) return null
        var rest = value.substring(schemeEnd + 3)
        if (rest.endsWith("/")) rest = rest.dropLast(1)
        val host: String
        var portText: String? = null
        if (rest.startsWith("[")) {
            val close = rest.indexOf(']')
            if (close < 0) return null
            val inside = rest.substring(1, close)
            if (inside.isEmpty() || !inside.all { it.isHexDigit() || it == ':' || it == '.' }) return null
            val address = Ipv6.parse(inside) ?: return null
            host = "[${Ipv6.serialize(address)}]"
            val after = rest.substring(close + 1)
            if (after.isNotEmpty()) {
                if (!after.startsWith(":")) return null
                portText = after.substring(1)
            }
        } else {
            var hostText = rest
            val colon = rest.indexOf(':')
            if (colon >= 0) {
                hostText = rest.substring(0, colon)
                portText = rest.substring(colon + 1)
            }
            if (hostText.isEmpty() || !hostText.all { it.isAsciiLetterOrDigit() || it == '.' || it == '-' }) return null
            val lower = hostText.lowercase()
            host =
                when (val parsed = Ipv4.parseIfNumeric(lower)) {
                    Ipv4.Result.NotNumeric -> lower
                    Ipv4.Result.Invalid -> return null
                    is Ipv4.Result.Address -> Ipv4.serialize(parsed.value)
                }
        }
        var port: Int? = null
        if (portText != null) {
            if (portText.length !in 1..5 || !portText.all { it in '0'..'9' }) return null
            val number = portText.toInt()
            if (number > 65535) return null
            port = number
        }
        if (port == (if (scheme == "https") 443 else 80)) port = null
        if (scheme == "http" && host !in LOOPBACK) return null
        return "$scheme://$host${port?.let { ":$it" } ?: ""}"
    }

    /**
     * The scheme, host and port of an origin [normalize] wrote, read from the
     * string itself. The host is lower case, an IPv6 address keeps its
     * brackets (as NSH's request host does), and a trailing dot is dropped, as
     * NSH drops it from the hosts it checks. The port is the scheme's default
     * when the origin names none.
     */
    fun parts(origin: String): Parts? {
        if (normalize(origin) != origin) return null
        val schemeEnd = origin.indexOf("://")
        val scheme = origin.substring(0, schemeEnd)
        val authority = origin.substring(schemeEnd + 3)
        val hostEnd =
            if (authority.startsWith("[")) authority.indexOf(']') + 1
            else authority.indexOf(':').let { if (it < 0) authority.length else it }
        val host = authority.substring(0, hostEnd).trimEnd('.')
        if (host.isEmpty()) return null
        val portText = authority.substring(hostEnd).removePrefix(":")
        val port = if (portText.isEmpty()) (if (scheme == "https") 443 else 80) else portText.toInt()
        return Parts(scheme, host, port)
    }

    /** The host and port a user reads an instance by: what the picker shows. */
    fun displayName(origin: String): String = origin.substringAfter("://")

    private fun Char.isHexDigit() = this in '0'..'9' || this in 'a'..'f' || this in 'A'..'F'

    private fun Char.isAsciiLetterOrDigit() = this in 'a'..'z' || this in 'A'..'Z' || this in '0'..'9'
}

/**
 * Names an instance's files on the device: SHA-256 of its origin in hex, so
 * two instances never share a directory or a credential (a 64-bit hash may
 * collide).
 */
object InstanceKeys {
    fun of(origin: String): String =
        MessageDigest.getInstance("SHA-256").digest(origin.toByteArray()).joinToString("") { "%02x".format(it) }
}

/** The URL standard's IPv4 parser, for a host that ends in a number. */
internal object Ipv4 {
    sealed class Result {
        data object NotNumeric : Result()

        data object Invalid : Result()

        data class Address(val value: Long) : Result()
    }

    /**
     * Whether the host's last label is a number (decimal, or `0x` hex): such a
     * host must be an IPv4 address, and is invalid otherwise.
     */
    fun parseIfNumeric(host: String): Result {
        val parts = host.split(".").toMutableList()
        if (parts.last() == "") parts.removeAt(parts.size - 1)
        val last = parts.lastOrNull()
        if (last.isNullOrEmpty()) return Result.NotNumeric
        val endsInNumber =
            last.all { it in '0'..'9' } ||
                ((last.startsWith("0x") || last.startsWith("0X")) &&
                    last.drop(2).all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' })
        if (!endsInNumber) return Result.NotNumeric
        if (parts.size > 4) return Result.Invalid
        val numbers = parts.map { number(it) ?: return Result.Invalid }
        if (numbers.dropLast(1).any { it > 255 }) return Result.Invalid
        val remaining = 5 - numbers.size
        // A part above any address saturates to Long.MAX_VALUE.
        if (numbers.last() >= (1L shl (8 * remaining))) return Result.Invalid
        var address = numbers.last()
        numbers.dropLast(1).forEachIndexed { index, number -> address += number shl (8 * (3 - index)) }
        return Result.Address(address)
    }

    /** One part: decimal, octal after a `0`, hex after `0x` (`0x` alone is 0). */
    private fun number(part: String): Long? {
        if (part.isEmpty()) return null
        var digits = part
        var radix = 10
        if (digits.length >= 2 && (digits.startsWith("0x") || digits.startsWith("0X"))) {
            digits = digits.drop(2)
            radix = 16
        } else if (digits.length >= 2 && digits.startsWith("0")) {
            digits = digits.drop(1)
            radix = 8
        }
        if (digits.isEmpty()) return 0
        var value = 0L
        for (char in digits) {
            val digit = Character.digit(char, radix)
            if (digit < 0) return null
            // Anything this large is far above any valid address: it stays
            // there, and the rest must still be digits.
            value = if (value > (Long.MAX_VALUE - digit) / radix) Long.MAX_VALUE else value * radix + digit
        }
        return value
    }

    fun serialize(address: Long): String = (0 until 4).joinToString(".") { ((address shr (8 * (3 - it))) and 0xff).toString() }
}

/** The URL standard's IPv6 parser and serializer. */
internal object Ipv6 {
    fun parse(input: String): IntArray? {
        val chars = input.toCharArray()
        val address = IntArray(8)
        var pieceIndex = 0
        var compress: Int? = null
        var pointer = 0
        fun at(index: Int): Char? = if (index < chars.size) chars[index] else null
        fun hex(c: Char?): Int = if (c == null) -1 else Character.digit(c, 16)
        if (at(pointer) == ':') {
            if (at(pointer + 1) != ':') return null
            pointer += 2
            pieceIndex += 1
            compress = pieceIndex
        }
        while (at(pointer) != null) {
            if (pieceIndex >= 8) return null
            if (at(pointer) == ':') {
                if (compress != null) return null
                pointer += 1
                pieceIndex += 1
                compress = pieceIndex
                continue
            }
            var value = 0
            var length = 0
            while (length < 4 && hex(at(pointer)) >= 0) {
                value = value * 0x10 + hex(at(pointer))
                pointer += 1
                length += 1
            }
            if (at(pointer) == '.') {
                if (length == 0) return null
                pointer -= length
                if (pieceIndex > 6) return null
                var numbersSeen = 0
                while (at(pointer) != null) {
                    var ipv4Piece: Int? = null
                    if (numbersSeen > 0) {
                        if (at(pointer) == '.' && numbersSeen < 4) pointer += 1 else return null
                    }
                    val first = at(pointer)
                    if (first == null || first !in '0'..'9') return null
                    while (at(pointer)?.let { it in '0'..'9' } == true) {
                        val number = at(pointer)!! - '0'
                        val current = ipv4Piece
                        ipv4Piece =
                            when (current) {
                                null -> number
                                0 -> return null
                                else -> current * 10 + number
                            }
                        if (ipv4Piece > 255) return null
                        pointer += 1
                    }
                    address[pieceIndex] = address[pieceIndex] * 0x100 + ipv4Piece!!
                    numbersSeen += 1
                    if (numbersSeen == 2 || numbersSeen == 4) pieceIndex += 1
                }
                if (numbersSeen != 4) return null
                break
            } else if (at(pointer) == ':') {
                pointer += 1
                if (at(pointer) == null) return null
            } else if (at(pointer) != null) {
                return null
            }
            address[pieceIndex] = value
            pieceIndex += 1
        }
        if (compress != null) {
            var swaps = pieceIndex - compress
            pieceIndex = 7
            while (pieceIndex != 0 && swaps > 0) {
                val other = compress + swaps - 1
                val held = address[pieceIndex]
                address[pieceIndex] = address[other]
                address[other] = held
                pieceIndex -= 1
                swaps -= 1
            }
        } else if (pieceIndex != 8) {
            return null
        }
        return address
    }

    fun serialize(address: IntArray): String {
        // The first longest run of two or more zero pieces becomes `::`.
        var compress: Int? = null
        var bestLength = 1
        var index = 0
        while (index < 8) {
            if (address[index] == 0) {
                var end = index
                while (end < 8 && address[end] == 0) end += 1
                if (end - index > bestLength) {
                    bestLength = end - index
                    compress = index
                }
                index = end
            } else {
                index += 1
            }
        }
        val output = StringBuilder()
        var ignore0 = false
        for (pieceIndex in 0 until 8) {
            if (ignore0 && address[pieceIndex] == 0) continue
            ignore0 = false
            if (compress == pieceIndex) {
                output.append(if (pieceIndex == 0) "::" else ":")
                ignore0 = true
                continue
            }
            output.append(Integer.toHexString(address[pieceIndex]))
            if (pieceIndex != 7) output.append(':')
        }
        return output.toString()
    }
}
