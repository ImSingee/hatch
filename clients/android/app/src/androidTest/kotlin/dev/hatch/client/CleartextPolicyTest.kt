package dev.hatch.client

import android.security.NetworkSecurityPolicy
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlin.test.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

/** A development build reaches plain HTTP only on loopback, the addresses the shell takes `http://` for. */
@RunWith(AndroidJUnit4::class)
class CleartextPolicyTest {
    @Test
    fun onlyLoopbackTakesPlainHttp() {
        val policy = NetworkSecurityPolicy.getInstance()
        for ((host, allowed) in
            listOf(
                "localhost" to true,
                "127.0.0.1" to true,
                "::1" to true,
                "10.0.2.2" to false,
                "192.168.1.2" to false,
                "hatch.example.test" to false,
            )) {
            assertEquals(allowed, policy.isCleartextTrafficPermitted(host), host)
        }
    }
}
