import Foundation
import Network

/// An IPv4 address.
struct DeviceHttpIP: Hashable, CustomStringConvertible {
    let bits: UInt32

    init(bits: UInt32) { self.bits = bits }

    init(_ a: UInt8, _ b: UInt8, _ c: UInt8, _ d: UInt8) {
        bits = [a, b, c, d].reduce(0) { $0 << 8 | UInt32($1) }
    }

    init(_ address: IPv4Address) { bits = address.rawValue.reduce(0) { $0 << 8 | UInt32($1) } }

    static let localhost = DeviceHttpIP(127, 0, 0, 1)

    var address: IPv4Address { IPv4Address(Data([24, 16, 8, 0].map { UInt8(truncatingIfNeeded: bits >> $0) }))! }
    var description: String { [24, 16, 8, 0].map { String(bits >> $0 & 0xFF) }.joined(separator: ".") }
    fileprivate var isOnlyHere: Bool { bits >> 24 == 127 || bits >> 16 == 169 << 8 | 254 || bits == 0 }
}

/// The networks a server on the device may be reached on: those of its Wi-Fi
/// and Ethernet, and never a VPN's or a phone line's. The desktop core's
/// `net.rs` has the same rules.
struct DeviceHttpPlace: Equatable {
    let address: DeviceHttpIP
    let mask: DeviceHttpIP
    private let network: DeviceHttpIP

    /// `network` is the address's own but in a test.
    init(address: DeviceHttpIP, mask: DeviceHttpIP, network: DeviceHttpIP? = nil) {
        self.address = address
        self.mask = mask
        self.network = network ?? DeviceHttpIP(bits: address.bits & mask.bits)
    }

    /// Whether `sender` is in this network, rather than behind a router of
    /// it. The device itself is.
    func isNear(_ sender: DeviceHttpIP) -> Bool { sender.bits & mask.bits == network.bits }
}

/// Where this device is now, the first place first in a link.
@MainActor
protocol DeviceHttpNetworks: AnyObject {
    var places: [DeviceHttpPlace] { get }
}

/// A network interface with an IPv4 address, as the kernel describes it.
struct DeviceHttpInterface {
    /// `IFF_…`.
    let flags: UInt32
    /// `IFT_…`.
    let type: UInt8
    let place: DeviceHttpPlace

    /// Wi-Fi is an Ethernet interface for the kernel. A VPN's is a line
    /// between two points, a phone line and a hotspot's bridge have types of
    /// their own. `NWInterface.type` does not tell: it can call a VPN's Wi-Fi.
    var isNearby: Bool {
        let runs = UInt32(IFF_UP | IFF_RUNNING | IFF_BROADCAST)
        return flags & runs == runs && flags & UInt32(IFF_POINTOPOINT) == 0 && type == UInt8(IFT_ETHER)
            && !place.address.isOnlyHere
    }
}

@MainActor
final class SystemNetworks: DeviceHttpNetworks {
    private var monitors: [NWPathMonitor] = []

    /// Calls `changed` whenever the device may be in other places: a VPN that
    /// carries everything can hide what happens to the Wi-Fi behind it.
    init(changed: @escaping @MainActor () -> Void) {
        for kind in [NWInterface.InterfaceType.wifi, .wiredEthernet] {
            let monitor = NWPathMonitor(requiredInterfaceType: kind)
            monitor.pathUpdateHandler = { _ in MainActor.assumeIsolated { changed() } }
            monitor.start(queue: .main)
            monitors.append(monitor)
        }
    }

    deinit { monitors.forEach { $0.cancel() } }

    var places: [DeviceHttpPlace] { Self.interfaces().filter(\.isNearby).map(\.place) }

    private static func interfaces() -> [DeviceHttpInterface] {
        var first: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&first) == 0 else { return [] }
        defer { freeifaddrs(first) }
        let entries = sequence(first: first, next: { $0?.pointee.ifa_next }).compactMap { $0?.pointee }
        var types: [String: UInt8] = [:]
        for entry in entries where entry.ifa_addr?.pointee.sa_family == sa_family_t(AF_LINK) {
            types[String(cString: entry.ifa_name)] =
                entry.ifa_data?.assumingMemoryBound(to: if_data.self).pointee.ifi_type
        }
        return entries.compactMap { entry in
            // The mask's family is not always set: it is the address's.
            guard let address = entry.ifa_addr, let mask = entry.ifa_netmask,
                address.pointee.sa_family == sa_family_t(AF_INET), let type = types[String(cString: entry.ifa_name)]
            else { return nil }
            return DeviceHttpInterface(
                flags: entry.ifa_flags, type: type, place: .init(address: ipv4(address), mask: ipv4(mask)))
        }
    }

    private static func ipv4(_ address: UnsafeMutablePointer<sockaddr>) -> DeviceHttpIP {
        address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) {
            DeviceHttpIP(bits: UInt32(bigEndian: $0.pointee.sin_addr.s_addr))
        }
    }
}
