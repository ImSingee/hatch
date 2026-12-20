package dev.hatch.shell

import java.net.InetAddress
import kotlin.test.Test
import kotlin.test.assertEquals

/** Which instance addresses need the local network permission. */
class LocalAddressesTest {
    @Test
    fun privateLinkLocalAndUniqueLocalAddressesAreLocal() {
        for ((literal, local) in
            listOf(
                "10.1.2.3" to true,
                "172.16.0.1" to true,
                "172.31.255.255" to true,
                "192.168.1.20" to true,
                "169.254.10.1" to true,
                "fd12:3456::1" to true,
                "fc00::1" to true,
                "fe80::1" to true,
                "127.0.0.1" to false,
                "::1" to false,
                "172.32.0.1" to false,
                "8.8.8.8" to false,
                "100.64.0.1" to false,
                "2001:db8::1" to false,
            )) {
            assertEquals(local, LocalAddresses.isLocal(InetAddress.getByName(literal)), literal)
        }
        assertEquals(
            true,
            LocalAddresses.anyLocal(listOf(InetAddress.getByName("8.8.8.8"), InetAddress.getByName("192.168.0.2"))),
        )
    }

    @Test
    fun aMulticastDnsNameIsLocalBeforeItIsResolved() {
        // Resolving a `.local` name already needs the permission.
        for (host in listOf("hatch.local", "Hatch.LOCAL", "nas.local.")) assertEquals(true, LocalAddresses.isMulticastDnsName(host), host)
        for (host in listOf("hatch.example.test", "local", "hatch.localhost", "192.168.1.2")) {
            assertEquals(false, LocalAddresses.isMulticastDnsName(host), host)
        }
    }
}
