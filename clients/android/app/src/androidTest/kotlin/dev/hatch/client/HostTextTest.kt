package dev.hatch.client

import android.content.Context
import android.content.res.Configuration
import androidx.test.platform.app.InstrumentationRegistry
import java.util.Locale
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals

/** The app's own words exist in each language the platform UI has, and go by the one it hands over, not by the device's. */
class HostTextTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private fun device(tag: String): Context =
        context.createConfigurationContext(Configuration().apply { setLocale(Locale.forLanguageTag(tag)) })

    @AfterTest
    fun reset() {
        HostText.language = null
    }

    @Test
    fun everyTextIsInBothLanguages() {
        for (field in R.string::class.java.fields.filter { it.name != "app_name" }) {
            val id = field.getInt(null)
            HostText.language = "en"
            val english = HostText.get(device("zh-Hans-CN"), id, NAME, NAME)
            HostText.language = "zh-CN"
            val chinese = HostText.get(device("en-US"), id, NAME, NAME)
            assertNotEquals(english, chinese, field.name)
            assertEquals(english.split(NAME).size, chinese.split(NAME).size, field.name)
        }
    }

    @Test
    fun withoutAPickTheDeviceDecides() {
        assertEquals("取消", HostText.get(device("zh-Hans-CN"), R.string.cancel))
        assertEquals("Cancel", HostText.get(device("zh-Hant-TW"), R.string.cancel))
        assertEquals("在 hatch.example 上打开？", HostText.get(device("zh-CN"), R.string.open_on_title, "hatch.example"))
    }

    @Test
    fun theLanguageOutlivesTheApp() {
        for (language in listOf("zh-CN", null)) {
            HostText.language = language
            HostText.start(context)
            assertEquals(language, HostText.language)
        }
    }

    private companion object {
        /** What a text takes, once or twice, where it takes something. */
        const val NAME = "hatch.example"
    }
}
