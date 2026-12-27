package dev.hatch.shell

import kotlin.test.Test
import kotlin.test.assertEquals

class AcceptedFilesTest {
    private fun types(vararg accept: String) =
        AcceptedFiles.types(accept.toList(), mapOf("csv" to "text/comma-separated-values", "pdf" to "application/pdf")::get) { !it.startsWith("application/x-") }

    /** A file shows under each name providers give its type; what the device cannot name leaves none out. */
    @Test
    fun namesTheTypesThePickerShows() {
        val csv = listOf("text/csv", "text/comma-separated-values")
        assertEquals(csv, types(".csv"))
        assertEquals(csv, types("text/csv"))
        assertEquals(csv + "application/pdf" + "image/*", types(".CSV, .pdf", "image/*"))
        for (any in listOf("", "*/*", ".csv,.beds", "application/x-beds", "text/csv,application/x-beds")) assertEquals(emptyList(), types(any), any)
    }
}
