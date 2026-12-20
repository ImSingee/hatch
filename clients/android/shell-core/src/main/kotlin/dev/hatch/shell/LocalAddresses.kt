package dev.hatch.shell

import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress

/**
 * Whether an instance lives on the local network, where Android 17 asks the
 * user before an app reaches it (`ACCESS_LOCAL_NETWORK`): a private IPv4
 * address (RFC 1918), a link-local one, or an IPv6 unique local address.
 * Loopback is this device, not the network.
 */
object LocalAddresses {
    fun isLocal(address: InetAddress): Boolean =
        when (address) {
            is Inet4Address -> address.isSiteLocalAddress || address.isLinkLocalAddress
            // fc00::/7, and the link-local fe80::/10.
            is Inet6Address -> (address.address[0].toInt() and 0xfe) == 0xfc || address.isLinkLocalAddress
            else -> false
        }

    /** Whether any of [addresses] (a host's, as resolved) is local. */
    fun anyLocal(addresses: List<InetAddress>): Boolean = addresses.any(::isLocal)

    /** A `.local` name: resolving it already needs the permission, so it is asked for first. */
    fun isMulticastDnsName(host: String): Boolean {
        val name = host.lowercase().removeSuffix(".")
        return name.endsWith(".local") && name.length > ".local".length
    }
}
