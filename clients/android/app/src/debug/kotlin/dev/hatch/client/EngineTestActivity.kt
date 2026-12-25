package dev.hatch.client

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge

/**
 * An empty screen for the engine tests (app/src/androidTest) to put NSH
 * views in: in debug builds only, as tests can open only the app's own
 * activities. Like the app's screen it reaches under the system bars, which
 * Android does by itself only from 15.
 */
class EngineTestActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
    }
}
