package dev.hatch.shell

import java.net.Inet4Address
import java.net.InetAddress

/** An IPv4 address. */
@JvmInline
value class DeviceHttpIp(val bits: Int) {
    constructor(a: Int, b: Int, c: Int, d: Int) : this((a shl 24) or (b shl 16) or (c shl 8) or d)

    constructor(address: Inet4Address) : this(address.address.fold(0) { bits, byte -> (bits shl 8) or (byte.toInt() and 0xFF) })

    val address: InetAddress
        get() = InetAddress.getByAddress(parts.map { it.toByte() }.toByteArray())

    private val parts: List<Int>
        get() = listOf(24, 16, 8, 0).map { (bits ushr it) and 0xFF }

    override fun toString() = parts.joinToString(".")

    companion object {
        val LOCALHOST = DeviceHttpIp(127, 0, 0, 1)

        /** The mask of a network whose addresses share their first [length] bits. */
        fun mask(length: Int) = DeviceHttpIp(if (length <= 0) 0 else -1 shl (32 - length.coerceAtMost(32)))
    }
}

/**
 * A network a server on the device may be reached on: one of its Wi-Fi and
 * Ethernet, and never a VPN's, a phone line's or the device's own hotspot.
 */
data class DeviceHttpPlace(
    val address: DeviceHttpIp,
    val mask: DeviceHttpIp,
    /** What the system tells this network from the next one by, which may give the device the same address. */
    val id: Long = 0,
    /** The address's own but in a test. */
    private val network: DeviceHttpIp = DeviceHttpIp(address.bits and mask.bits),
) {
    /** Whether [sender] is in this network, rather than behind a router of it. The device itself is. */
    fun isNear(sender: DeviceHttpIp) = sender.bits and mask.bits == network.bits

    companion object {
        /**
         * A network of the device's, as the system describes it; null for one
         * where no server listens. A cable to a computer without a router has
         * an address (169.254.…) that nobody gave out.
         */
        fun of(network: Network): DeviceHttpPlace? {
            val address = network.address
            if (!network.isLan || network.isVpn || network.isOwn || address.isLoopbackAddress || address.isLinkLocalAddress || address.isAnyLocalAddress) return null
            return DeviceHttpPlace(DeviceHttpIp(address), DeviceHttpIp.mask(network.prefix), network.id)
        }
    }

    class Network(
        val address: Inet4Address,
        val prefix: Int,
        val id: Long,
        /** Over Wi-Fi or Ethernet. */
        val isLan: Boolean,
        val isVpn: Boolean,
        /** Its own hotspot or a tethered device's. */
        val isOwn: Boolean,
    )
}

/** Where this device is now, the first place first in a link. */
fun interface DeviceHttpNetworks {
    fun places(): List<DeviceHttpPlace>
}
