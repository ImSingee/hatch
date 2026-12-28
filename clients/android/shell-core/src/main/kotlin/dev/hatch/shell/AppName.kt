package dev.hatch.shell

import java.text.BreakIterator

/** An App's name as a question of Hatch's own shows it: its author chose it, and could write a question of their own with it. */
object AppName {
    private const val LONGEST = 40

    /** One plain line; empty when nothing one can read is left. */
    fun plain(name: String): String {
        val shown = name.codePoints().filter { isSpace(it) || !(Character.getType(it) == Character.CONTROL.toInt() || isUnseen(it) && !joins(it)) }.toArray()
        if (shown.all { isSpace(it) || isUnseen(it) }) return ""
        val line = String(shown, 0, shown.size).split(SPACES).filter { it.isNotEmpty() }.joinToString(" ")
        val letters = BreakIterator.getCharacterInstance().apply { setText(line) }
        val end = letters.next(LONGEST)
        return if (end == BreakIterator.DONE || end == line.length) line else line.substring(0, end).trimEnd() + "…"
    }

    private val SPACES = Regex("[\\s\\u0085\\p{Z}]+")

    private fun isSpace(point: Int) = SPACES.matches(String(Character.toChars(point)))

    /** What nobody sees (`Default_Ignorable_Code_Point`), the marks that turn the direction of the text around among it, the question's too. */
    private fun isUnseen(point: Int) = UNSEEN.any { point in it }

    private val UNSEEN =
        listOf(
            0xAD..0xAD, 0x34F..0x34F, 0x61C..0x61C, 0x115F..0x1160, 0x17B4..0x17B5, 0x180B..0x180F, 0x200B..0x200F, 0x202A..0x202E,
            0x2060..0x206F, 0x3164..0x3164, 0xFE00..0xFE0F, 0xFEFF..0xFEFF, 0xFFA0..0xFFA0, 0xFFF0..0xFFF8, 0x1BCA0..0x1BCA3,
            0x1D173..0x1D17A, 0xE0000..0xE0FFF,
        )

    /** What shapes the letters or the pictures beside it. */
    private fun joins(point: Int) = point == 0x200C || point == 0x200D || point == 0xFE0E || point == 0xFE0F
}
