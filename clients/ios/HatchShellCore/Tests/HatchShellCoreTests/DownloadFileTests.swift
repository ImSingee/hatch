import XCTest

@testable import HatchShellCore

/// The desktop host's cases (`clients/desktop/crates/core/src/downloads.rs`).
final class DownloadFileTests: XCTestCase {
    func testAFileIsSavedUnderAPlainVisibleName() {
        for (suggested, name) in [
            ("report.pdf", "report.pdf"), ("报告 2026.pdf", "报告 2026.pdf"), ("../../etc/passwd", "passwd"),
            ("C:\\temp\\a.txt", "a.txt"), (".zshrc", "download"), ("..", "download"), ("folder/", "download"),
            ("  ", "download"), ("", "download"), ("a\nb\0.txt", "ab.txt"), ("a\r\nb.txt", "ab.txt"),
            ("photo\u{202e}gpj.exe", "photogpj.exe"),
            // One character to Swift, two in a path.
            ("folder/\u{301}report.pdf", "\u{301}report.pdf"), ("folder\\\u{301}a.pdf", "\u{301}a.pdf"),
            (".\u{301}zshrc", "download"),
        ] {
            XCTAssertEqual(DownloadFile.name(suggested), name, suggested)
        }
        let long = DownloadFile.name(String(repeating: "文", count: 200) + ".pdf")
        XCTAssertTrue(long.utf8.count <= DownloadFile.longest && long.hasSuffix("文.pdf"), long)
    }

    func testOnlyAFileOfTheInstanceIsDownloadedWithTheSession() {
        let origin = "https://a.example.com"
        for fine in [
            "https://a.example.com/api/agent/attachments/at_1",
            "https://a.example.com/api/app/app_1/download?mode=repo",
        ] {
            XCTAssertEqual(DownloadFile.address(fine, origin: origin)?.absoluteString, fine)
        }
        for refused in [
            "https://b.example.com/api/agent/attachments/at_1", "http://a.example.com/api/agent/attachments/at_1",
            "https://a.example.com.b.example/api/agent/attachments/at_1",
            "https://u:p@a.example.com/api/agent/attachments/at_1", "https://a.example.com/api/auth/handoffs/x",
            "https://a.example.com/api/app/app_1/download/../../../auth/x",
            "https://a.example.com/api/app/a%2f..%2fb/download", "https://a.example.com/api/app//download",
            "https://a.example.com/api/agent/attachments/..", "https://a.example.com/settings", "file:///etc/passwd", "",
        ] {
            XCTAssertNil(DownloadFile.address(refused, origin: origin), refused)
        }
    }

    func testTheHeaderNamesTheFile() {
        for (header, name) in [
            ("attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A%20a%27b.pdf", "报告 a'b.pdf"),
            ("attachment; filename=\"a; b.zip\"", "a; b.zip"),
            ("attachment; filename=\"old.txt\"; filename*=utf-8'en'new.txt", "new.txt"),
            ("attachment; FileName=plain.txt", "plain.txt"), ("attachment", nil),
        ] {
            XCTAssertEqual(DownloadFile.suggested(header), name, header)
        }
        XCTAssertTrue(DownloadFile.isAttachment("Attachment; filename=a.csv"))
        XCTAssertFalse(DownloadFile.isAttachment("inline; filename=attachment"))
    }
}
