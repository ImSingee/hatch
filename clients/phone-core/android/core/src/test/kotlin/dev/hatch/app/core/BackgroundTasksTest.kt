package dev.hatch.app.core

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The shared cases (`clients/phone-core/fixtures/background-tasks`), which every phone shell's core runs. */
class BackgroundTasksTest {
    private val fixture = Json.parse(File("../../fixtures/background-tasks/schedule.json").readText()) as Map<*, *>

    private fun cases(name: String) = (fixture[name] as List<*>).map { it as Map<*, *> }.also { assertTrue(it.isNotEmpty(), name) }

    private fun long(value: Any?): Long = (value as Number).toLong()

    private fun task(value: Any?) = BackgroundTaskRecord.from(value)!!

    private fun tasks(value: Any?) = (value as List<*>).map(::task)

    private fun key(value: Any?) =
        (value as Map<*, *>?)?.let { BackgroundSchedule.Key(it["instance"] as String, it["appId"] as String, it["name"] as String) }

    @Test
    fun whichTaskRunsAndWhenTheSystemIsAskedForTime() {
        for (case in cases("next")) {
            val entries =
                (case["entries"] as List<*>).map { entry ->
                    (entry as Map<*, *>).let { BackgroundSchedule.Entry(it["instance"] as String, it["appId"] as String, task(it["task"])) }
                }
            val next =
                BackgroundSchedule.next(
                    entries,
                    long(case["now"]),
                    long(case["left"]),
                    (case["tried"] as List<*>).mapNotNull(::key).toSet(),
                    (case["skipping"] as List<*>).map { it as String }.toSet(),
                )
            assertEquals(key(case["expected"]), next?.key, "${case["name"]}")
            assertEquals(case["wake"]?.let(::long), BackgroundSchedule.wake(entries, long(case["now"])), "${case["name"]}")
        }
    }

    @Test
    fun whatIsKeptOfARun() {
        for (case in cases("started")) {
            assertEquals(task(case["expected"]), task(case["before"]).started(long(case["at"])), "${case["name"]}")
        }
        for (case in cases("set")) {
            val read = runCatching { BackgroundTaskDeclaration.read(mapOf("tasks" to case["tasks"])) }
            val expected =
                (case["expected"] as List<*>?)?.map { it as Map<*, *> }?.map { BackgroundTaskDeclaration(it["name"] as String, (it["everyMinutes"] as Number).toInt()) }
            assertEquals(expected, read.getOrNull(), "${case["name"]}")
            if (expected == null) assertEquals("invalid_argument", (read.exceptionOrNull() as PlatformException).code, "${case["name"]}")
        }
        for (case in cases("outcomes")) {
            val outcome = BackgroundTaskOutcome.entries.single { it.wire == case["outcome"] }
            val finished = task(case["before"]).finished(outcome, long(case["startedAt"]), long(case["endedAt"]))
            assertEquals(task(case["expected"]), finished, "${case["name"]}")
            assertEquals(finished, task(Json.parse(Json.stringify(finished.json()))), "${case["name"]}, as it is kept")
        }
    }

    @Test
    fun whatIsKeptWhenAnAppRegistersAgain() {
        for (case in cases("merge")) {
            val declared =
                (case["declared"] as List<*>).map { task ->
                    (task as Map<*, *>).let { BackgroundTaskDeclaration(it["name"] as String, (it["everyMinutes"] as Number).toInt()) }
                }
            val merged = BackgroundTaskRecord.merge(tasks(case["before"]), declared, case["newDeployment"] as Boolean, long(case["at"]))
            assertEquals(tasks(case["expected"]), merged, "${case["name"]}")
        }
    }
}
