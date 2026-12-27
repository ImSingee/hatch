package dev.hatch.shell

import java.text.DecimalFormatSymbols
import java.util.Locale

/** A number as the user types it, with their language's digits and decimal separator, or a point. */
object NumberText {
    /** Null for a text that is no number, or not yet. */
    fun read(text: String, locale: Locale): Double? {
        val symbols = DecimalFormatSymbols.getInstance(locale)
        val plain =
            text.trim().map { char ->
                when {
                    char.isDigit() -> '0' + char.digitToInt()
                    char == symbols.decimalSeparator -> '.'
                    char == symbols.minusSign -> '-'
                    else -> char
                }
            }
        // As a person writes one: not "1e5", "NaN" or "1f".
        return plain.joinToString("").takeIf { NUMBER.matches(it) }?.toDouble()
    }

    /** What [read] reads as [number]. */
    fun write(number: Double, locale: Locale): String =
        number.toBigDecimal().stripTrailingZeros().toPlainString().replace('.', DecimalFormatSymbols.getInstance(locale).decimalSeparator)

    private val NUMBER = Regex("^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$")
}
