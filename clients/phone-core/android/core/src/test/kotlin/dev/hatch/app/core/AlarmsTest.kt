package dev.hatch.app.core

import java.io.File
import java.time.ZoneId
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/** The shared cases (`clients/phone-core/fixtures/alarms`), which every shell's core runs. */
class AlarmsTest {
    private val fixture = Json.parse(File("../../fixtures/alarms/schedule.json").readText()) as Map<*, *>

    private fun cases(name: String): List<Map<*, *>> =
        (fixture[name] as List<*>).map { it as Map<*, *> }.also { assertTrue(it.size > 5, name) }

    private fun long(value: Any?): Long = (value as Number).toLong()

    private fun record(value: Any?): AlarmRecord? = (value as Map<*, *>?)?.let { AlarmRecord.from(it)!! }

    @Test
    fun whatAnAppMaySet() {
        for (case in cases("read")) {
            val args = case["args"] as Map<*, *>
            val expected = case["expected"] as Map<*, *>?
            if (expected == null) {
                assertEquals("invalid_argument", assertFailsWith<PlatformException>("${case["name"]}") { Alarm.read(args) }.code, "${case["name"]}")
            } else {
                assertEquals(Json.parse(Json.stringify(expected)), Json.parse(Json.stringify(Alarm.read(args).json())), "${case["name"]}")
            }
        }
    }

    @Test
    fun whenANewOneRings() {
        for (case in cases("first")) {
            val expected = case["expected"] as Map<*, *>?
            val first = AlarmRecord.first(Alarm.read(case["alarm"] as Map<*, *>), long(case["now"]), ZoneId.of(case["zone"] as String))
            assertEquals(expected?.let { long(it["next"]) to it["day"] }, first?.let { it.next to it.day }, "${case["name"]}")
        }
    }

    @Test
    fun whatBecomesOfAKeptOne() {
        for (case in cases("settle")) {
            val expected = case["expected"] as Map<*, *>
            val settled = record(case["record"])!!.settle(long(case["now"]), ZoneId.of(case["zone"] as String))
            assertEquals(
                AlarmRecord.Settled(record(expected["keeps"]), expected["rings"] as Boolean, expected["missed"]?.let(::long)),
                settled,
                "${case["name"]}",
            )
        }
    }
}
