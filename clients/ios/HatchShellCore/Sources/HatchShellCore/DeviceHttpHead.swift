import CLLHTTP
import Foundation

/// Reads the head of one request as it comes in, in whatever pieces, with
/// llhttp at its strictest. It takes the first request of a connection and
/// nothing after it: a connection is closed after its answer.
final class DeviceHttpHead {
    enum Read: Equatable {
        case more
        /// The whole head, and what of its body came with it.
        case head(DeviceHttp.Head, body: Data)
        case refused(DeviceHttp.Refused)
    }

    private let parser = UnsafeMutablePointer<llhttp_t>.allocate(capacity: 1)
    private let settings = UnsafeMutablePointer<llhttp_settings_t>.allocate(capacity: 1)
    private var scheme: [UInt8] = []
    private var target: [UInt8] = []
    private var name: [UInt8] = []
    private var value: [UInt8] = []
    private var headers: [DeviceHttp.Head.Header] = []
    private var size = 0
    private var status: Int?
    private var done = false

    init() {
        llhttp_settings_init(settings)
        settings.pointee.on_protocol = { DeviceHttpHead.of($0).add(\.scheme, $1, $2) }
        settings.pointee.on_url = { DeviceHttpHead.of($0).add(\.target, $1, $2) }
        settings.pointee.on_header_field = { DeviceHttpHead.of($0).add(\.name, $1, $2) }
        settings.pointee.on_header_value = { DeviceHttpHead.of($0).add(\.value, $1, $2) }
        settings.pointee.on_header_value_complete = { DeviceHttpHead.of($0).header() }
        settings.pointee.on_headers_complete = {
            DeviceHttpHead.of($0).done = true
            return Int32(HPE_PAUSED.rawValue)
        }
        llhttp_init(parser, HTTP_REQUEST, settings)
        parser.pointee.data = Unmanaged.passUnretained(self).toOpaque()
    }

    deinit {
        parser.deallocate()
        settings.deallocate()
    }

    /// Takes the next bytes of the connection. Nothing more is read after a
    /// head or a refusal.
    func read(_ data: Data) -> Read {
        if let status { return .refused(.init(status: status)) }
        guard !done, !data.isEmpty else { return .more }
        // Not more than may still belong to a head: the rest is not looked at.
        let room = DeviceHttp.maxHead - size
        let part = data.prefix(room)
        let (error, taken) = part.withUnsafeBytes { bytes -> (llhttp_errno_t, Int) in
            guard let start = bytes.bindMemory(to: CChar.self).baseAddress else { return (HPE_OK, 0) }
            let error = llhttp_execute(parser, start, bytes.count)
            guard error != HPE_OK, let at = llhttp_get_error_pos(parser) else { return (error, bytes.count) }
            return (error, at - start)
        }
        size += taken
        if done {
            // As the desktop's: neither what comes before 1.0 nor what is
            // not read this way, nor RTSP, which llhttp reads too.
            guard scheme.elementsEqual("HTTP".utf8), parser.pointee.http_major == 1, parser.pointee.http_minor <= 1
            else { return refuse(400) }
            let method = String(cString: llhttp_method_name(llhttp_method_t(UInt32(parser.pointee.method))))
            return .head(.init(method: method, target: target, headers: headers), body: Data(data.dropFirst(taken)))
        }
        guard error == HPE_OK else {
            // It minds a length beside a transfer's encoding before the
            // headers end.
            let isEncoded =
                error == HPE_INVALID_TRANSFER_ENCODING
                || error == HPE_INVALID_CONTENT_LENGTH && headers.contains { $0.name == "transfer-encoding" }
            return refuse(status ?? (isEncoded ? 411 : 400))
        }
        return size < DeviceHttp.maxHead ? .more : refuse(431)
    }

    private func refuse(_ status: Int) -> Read {
        self.status = status
        return .refused(.init(status: status))
    }

    private static func of(_ parser: UnsafeMutablePointer<llhttp_t>?) -> DeviceHttpHead {
        Unmanaged<DeviceHttpHead>.fromOpaque(parser!.pointee.data).takeUnretainedValue()
    }

    private func add(
        _ part: ReferenceWritableKeyPath<DeviceHttpHead, [UInt8]>, _ start: UnsafePointer<CChar>?, _ count: Int
    ) -> Int32 {
        UnsafeRawBufferPointer(start: start, count: count).withMemoryRebound(to: UInt8.self) {
            self[keyPath: part].append(contentsOf: $0)
        }
        return 0
    }

    private func header() -> Int32 {
        guard headers.count < DeviceHttp.maxHeaders else {
            status = 431
            return -1
        }
        // The spaces after a value are no part of it (RFC 9112, 5.1).
        while value.last == 0x20 || value.last == 0x09 { value.removeLast() }
        headers.append(.init(name: String(decoding: name, as: UTF8.self).lowercased(), value: value))
        name = []
        value = []
        return 0
    }
}
