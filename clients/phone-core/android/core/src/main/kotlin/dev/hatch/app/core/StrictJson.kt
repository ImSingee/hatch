package dev.hatch.app.core

import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction

/**
 * JSON as RFC 8259 writes it, and nothing more, for bytes whose meaning must not depend on the reader: no
 * comments, other quotes, `=` or trailing commas (which org.json's tokener takes), byte order mark, invalid
 * UTF-8, lone surrogate or more than 127 nested containers (serde_json's limit, as NSH reads the header),
 * and no object with a key twice, which readers resolve differently (Android's org.json keeps the last copy,
 * the JVM's refuses it, Darwin's reader keeps the first). `scripts/grant.ts` and the Swift core read the same way
 * (`packages/hatch-platform-ui/grant-vectors.json`).
 */
sealed interface StrictJson {
    data object Null : StrictJson

    data class Bool(val value: Boolean) : StrictJson

    /** A number, as written. */
    data class Num(val text: String) : StrictJson

    data class Str(val value: String) : StrictJson

    data class Arr(val items: List<StrictJson>) : StrictJson

    data class Obj(val members: List<Pair<String, StrictJson>>) : StrictJson {
        operator fun get(key: String): StrictJson? = members.firstOrNull { it.first == key }?.second
    }

    /** Not strict JSON; [duplicate] is the path of a key's second copy (`capabilities.fs`), if that is why. */
    class Failure(val duplicate: String?) : Exception(duplicate?.let { "a key twice at $it" } ?: "not strict JSON")

    companion object {
        fun read(bytes: ByteArray): StrictJson {
            val text =
                try {
                    Charsets.UTF_8.newDecoder()
                        .onMalformedInput(CodingErrorAction.REPORT)
                        .onUnmappableCharacter(CodingErrorAction.REPORT)
                        .decode(ByteBuffer.wrap(bytes))
                        .toString()
                } catch (_: CharacterCodingException) {
                    throw Failure(null)
                }
            val reader = Reader(text)
            val value = reader.value(0)
            reader.whitespace()
            if (reader.at != text.length) throw Failure(null)
            return value
        }
    }

    private class Reader(val text: String) {
        var at = 0

        /** The path to the value being read, one segment per level (`.fs`, `[0]`), joined only to report a duplicate key. */
        private val path = ArrayList<String>()

        private fun duplicate(key: String): Nothing =
            throw Failure((path + ".$key").joinToString("").removePrefix("."))

        private val next: Char?
            get() = text.getOrNull(at)

        private fun fail(): Nothing = throw Failure(null)

        fun whitespace() {
            while (next == ' ' || next == '\t' || next == '\n' || next == '\r') at++
        }

        private fun expect(literal: String) {
            if (!text.startsWith(literal, at)) fail()
            at += literal.length
        }

        private fun hex4(): Int {
            if (at + 4 > text.length) fail()
            var unit = 0
            for (c in text.substring(at, at + 4)) {
                val digit =
                    when (c) {
                        in '0'..'9' -> c - '0'
                        in 'a'..'f' -> c - 'a' + 10
                        in 'A'..'F' -> c - 'A' + 10
                        else -> fail()
                    }
                unit = unit shl 4 or digit
            }
            at += 4
            return unit
        }

        private fun string(): String {
            expect("\"")
            val out = StringBuilder()
            while (true) {
                val c = next ?: fail()
                at++
                when {
                    c == '"' -> return out.toString()
                    c.code < 0x20 -> fail()
                    c != '\\' -> out.append(c)
                    else -> {
                        val e = next ?: fail()
                        at++
                        when (e) {
                            '"', '\\', '/' -> out.append(e)
                            'b' -> out.append('\b')
                            'f' -> out.append('\u000c')
                            'n' -> out.append('\n')
                            'r' -> out.append('\r')
                            't' -> out.append('\t')
                            'u' -> {
                                val unit = hex4()
                                if (unit in 0xDC00..0xDFFF) fail()
                                out.append(unit.toChar())
                                if (unit in 0xD800..0xDBFF) {
                                    expect("\\u")
                                    val low = hex4()
                                    if (low !in 0xDC00..0xDFFF) fail()
                                    out.append(low.toChar())
                                }
                            }
                            else -> fail()
                        }
                    }
                }
            }
        }

        private fun digits(): Int {
            val start = at
            while (next?.let { it in '0'..'9' } == true) at++
            return at - start
        }

        private fun number(): StrictJson {
            val start = at
            if (next == '-') at++
            if (next == '0') {
                at++
            } else {
                if (next?.let { it in '1'..'9' } != true) fail()
                digits()
            }
            if (next == '.') {
                at++
                if (digits() == 0) fail()
            }
            if (next == 'e' || next == 'E') {
                at++
                if (next == '+' || next == '-') at++
                if (digits() == 0) fail()
            }
            return Num(text.substring(start, at))
        }

        private fun array(depth: Int): StrictJson {
            if (depth >= 127) fail()
            at++
            whitespace()
            val items = mutableListOf<StrictJson>()
            if (next == ']') {
                at++
                return Arr(items)
            }
            while (true) {
                path += "[${items.size}]"
                items += value(depth + 1)
                path.removeAt(path.lastIndex)
                whitespace()
                if (next == ']') {
                    at++
                    return Arr(items)
                }
                expect(",")
            }
        }

        private fun obj(depth: Int): StrictJson {
            if (depth >= 127) fail()
            at++
            whitespace()
            val members = mutableListOf<Pair<String, StrictJson>>()
            val seen = HashSet<String>()
            if (next == '}') {
                at++
                return Obj(members)
            }
            while (true) {
                whitespace()
                val key = string()
                if (!seen.add(key)) duplicate(key)
                whitespace()
                expect(":")
                path += ".$key"
                members += key to value(depth + 1)
                path.removeAt(path.lastIndex)
                whitespace()
                if (next == '}') {
                    at++
                    return Obj(members)
                }
                expect(",")
            }
        }

        fun value(depth: Int): StrictJson {
            whitespace()
            return when (next) {
                '[' -> array(depth)
                '{' -> obj(depth)
                '"' -> Str(string())
                't' -> Bool(true).also { expect("true") }
                'f' -> Bool(false).also { expect("false") }
                'n' -> Null.also { expect("null") }
                null -> fail()
                else -> number()
            }
        }
    }
}
