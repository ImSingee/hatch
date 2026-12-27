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
    /// Nil until it is known.
    var places: [DeviceHttpPlace]? { get }
}

@MainActor
final class SystemNetworks: DeviceHttpNetworks {
    /// The names of the interfaces of each kind, once the system told.
    private var names: [NWInterface.InterfaceType: [String]] = [:]
    private var monitors: [NWPathMonitor] = []
    private static let kinds: [NWInterface.InterfaceType] = [.wifi, .wiredEthernet]

    /// Calls `changed` whenever the device may be in other places.
    init(changed: @escaping @MainActor () -> Void) {
        for kind in Self.kinds {
            let monitor = NWPathMonitor(requiredInterfaceType: kind)
            monitor.pathUpdateHandler = { [weak self] path in
                let found = path.availableInterfaces.filter { $0.type == kind }.map(\.name)
                MainActor.assumeIsolated {
                    guard let self else { return }
                    self.names[kind] = found
                    changed()
                }
            }
            monitor.start(queue: .main)
            monitors.append(monitor)
        }
    }

    deinit { monitors.forEach { $0.cancel() } }

    var places: [DeviceHttpPlace]? {
        guard names.count == Self.kinds.count else { return nil }
        let addresses = Self.addresses()
        return Self.kinds.flatMap { names[$0] ?? [] }.flatMap { name in
            addresses.filter { $0.name == name && !$0.place.address.isOnlyHere }.map(\.place)
        }
    }

    /// The IPv4 address of every interface that is up, by its name.
    private static func addresses() -> [(name: String, place: DeviceHttpPlace)] {
        var first: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&first) == 0 else { return [] }
        defer { freeifaddrs(first) }
        var found: [(name: String, place: DeviceHttpPlace)] = []
        for entry in sequence(first: first, next: { $0?.pointee.ifa_next }) {
            guard let entry = entry?.pointee else { break }
            let runs = UInt32(IFF_UP | IFF_RUNNING)
            // The mask's family is not always set: it is the address's.
            guard entry.ifa_flags & runs == runs, let address = entry.ifa_addr, let mask = entry.ifa_netmask,
                address.pointee.sa_family == sa_family_t(AF_INET)
            else { continue }
            found.append(
                (String(cString: entry.ifa_name), DeviceHttpPlace(address: ipv4(address), mask: ipv4(mask))))
        }
        return found
    }

    private static func ipv4(_ address: UnsafeMutablePointer<sockaddr>) -> DeviceHttpIP {
        address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) {
            DeviceHttpIP(bits: UInt32(bigEndian: $0.pointee.sin_addr.s_addr))
        }
    }
}
