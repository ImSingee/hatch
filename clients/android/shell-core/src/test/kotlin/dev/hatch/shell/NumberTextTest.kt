package dev.hatch.shell

import java.util.Locale
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class NumberTextTest {
    @Test
    fun `numbers are read as the user's language writes them`() {
        val arabic = Locale.forLanguageTag("ar-EG-u-nu-arab")
        for ((text, locale, number) in
            listOf(
                Triple("250", Locale.ENGLISH, 250.0),
                Triple("-0.5", Locale.ENGLISH, -0.5),
                Triple("2,5", Locale.GERMANY, 2.5),
                // Some keyboards have only a point.
                Triple("2.5", Locale.GERMANY, 2.5),
                Triple("٢٥٠", arabic, 250.0),
                Triple(" .5 ", Locale.ENGLISH, 0.5),
            )) assertEquals(number, NumberText.read(text, locale), text)
        for (text in listOf("", "-", ".", "1e5", "NaN", "Infinity", "1f", "0x1", "2,5", "1.2.3")) assertNull(NumberText.read(text, Locale.ENGLISH), text)
        for (number in listOf(0.0, 250.0, -0.25, 1e12)) assertEquals(number, NumberText.read(NumberText.write(number, Locale.GERMANY), Locale.GERMANY))
    }
}
