package dev.hatch.shell

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The desktop host's cases (`clients/desktop/crates/core/src/downloads.rs`). */
class DownloadFileTest {
    @Test
    fun aFileIsSavedUnderAPlainVisibleName() {
        for ((suggested, name) in
            listOf(
                "report.pdf" to "report.pdf",
                "报告 2026.pdf" to "报告 2026.pdf",
                "../../etc/passwd" to "passwd",
                "C:\\temp\\a.txt" to "a.txt",
                ".zshrc" to "download",
                ".." to "download",
                "folder/" to "download",
                "  " to "download",
                "" to "download",
                "a\nb\u0000.txt" to "ab.txt",
                "photo\u202egpj.exe" to "photogpj.exe",
            )) {
            assertEquals(name, DownloadFile.name(suggested), suggested)
        }
        for (character in listOf("文", "😀")) {
            val long = DownloadFile.name(character.repeat(200) + ".pdf")
            assertTrue(long.toByteArray().size <= DownloadFile.LONGEST && long.endsWith("$character.pdf"), long)
        }
    }

    /** A backend may answer any name: it does not hold the app up. */
    @org.junit.Test(timeout = 5_000)
    fun aVeryLongNameIsShortenedAtOnce() {
        assertEquals("a".repeat(DownloadFile.LONGEST - 4) + ".pdf", DownloadFile.name("a".repeat(1_000_000) + ".pdf"))
    }

    @Test
    fun onlyAFileOfTheInstanceIsDownloadedWithTheSession() {
        val origin = "https://a.example.com"
        for (fine in listOf("$origin/api/agent/attachments/at_1", "$origin/api/app/app_1/download?mode=repo")) {
            assertTrue(DownloadFile.isInstanceFile(fine, origin), fine)
        }
        for (refused in
            listOf(
                "https://b.example.com/api/agent/attachments/at_1",
                "http://a.example.com/api/agent/attachments/at_1",
                "https://a.example.com.b.example/api/agent/attachments/at_1",
                "https://u:p@a.example.com/api/agent/attachments/at_1",
                "$origin/api/auth/handoffs/x",
                "$origin/api/app/app_1/download/../../../auth/x",
                "$origin/api/app/a%2f..%2fb/download",
                "$origin/api/app//download",
                "$origin/api/agent/attachments/..",
                "$origin\\@b.example.com/api/agent/attachments/at_1",
                "$origin/settings",
                "file:///etc/passwd",
                "",
            )) {
            assertFalse(DownloadFile.isInstanceFile(refused, origin), refused)
        }
    }

    @Test
    fun theHeadersNameTheFileAndSayWhetherItIsOne() {
        for ((header, name) in
            listOf(
                "attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A%20a%27b.pdf" to "报告 a'b.pdf",
                "attachment; filename=\"a; b.zip\"" to "a; b.zip",
                "attachment; filename=\"old.txt\"; filename*=utf-8'en'new.txt" to "new.txt",
                "attachment; FileName=plain.txt" to "plain.txt",
                "attachment" to null,
            )) {
            assertEquals(name, DownloadFile.suggested(header), header)
        }
        assertTrue(DownloadFile.isFile("Attachment; filename=a.json", "application/json"))
        assertTrue(DownloadFile.isFile(null, "application/pdf"))
        assertTrue(DownloadFile.isFile("inline; filename=attachment", "Text/CSV; charset=utf-8"))
        for (answer in listOf("text/html; charset=utf-8", "application/json", "text/plain", "", null)) {
            assertFalse(DownloadFile.isFile("inline; filename=attachment", answer), "$answer")
        }
        assertEquals("报告 1.csv", DownloadFile.nameIn("https://a.example.com/x/%E6%8A%A5%E5%91%8A%201.csv?a=/b#c"))
        assertNull(DownloadFile.nameIn("https://a.example.com/x/"))
    }

    @Test
    fun aDataAddressHoldsItsFile() {
        fun read(url: String) = DownloadFile.data(url)?.let { (type, bytes) -> type to String(bytes) }
        assertEquals("text/csv" to "a,b\n报", read("data:text/csv;charset=utf-8,a%2Cb%0A报"))
        assertEquals("image/png" to "hello", read("data:image/png;base64,aGVsbG8%3D"))
        assertEquals("text/plain" to "", read("data:,"))
        for (none in listOf("data:text/csv", "data:a/b;base64,a", "https://a.example.com/,a")) assertNull(read(none), none)
    }
}
