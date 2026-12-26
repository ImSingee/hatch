package dev.hatch.app.core

/**
 * The `background-task` capability (`docs/background-tasks.md`): the host
 * calls an App registers its tasks and answers with.
 */
object BackgroundTasks {
    const val CAPABILITY = "background-task"

    /** `host.params.surface` of an engine started for a task. */
    const val SURFACE = "background-task"

    /** Sent to an App that is open. */
    const val EVENT = "hatch.background-task"

    const val SET = "set"
    const val STATUS = "status"

    /** The App took the request: it has this task, or at least hears of it. */
    const val STARTED = "started"
    const val DONE = "done"

    fun hostCall(method: String): String = "${HostBridge.NATIVE_PREFIX}$CAPABILITY.$method"

    /** The most tasks an App registers. */
    const val LIMIT = 8

    /** The shortest and longest interval, in minutes. */
    val MINUTES = 15..10080

    /**
     * What the App is told of a run: `host.params.backgroundTask` of an
     * engine of its own, or the event's data in an App that is open.
     * [deadline] is when the run ends at the latest, in Unix milliseconds.
     */
    fun request(id: String, name: String, deadline: Long): Map<String, Any> =
        mapOf("requestId" to id, "name" to name, "deadline" to deadline)
}

/** A task as its App registers it. */
data class BackgroundTaskDeclaration(val name: String, val everyMinutes: Int) {
    companion object {
        private val NAME = Regex("^[A-Za-z0-9_-]{1,64}$")

        private fun wrong(message: String): Nothing = throw PlatformException("invalid_argument", message = message)

        /**
         * Reads `set`'s `{ tasks: [{ name, triggers: [{ kind, … }] }] }`, the
         * App's whole list; throws `invalid_argument`. Only `{ kind:
         * "interval", everyMinutes }` is known; a trigger of another kind is
         * one this app does not have, and a task with no known trigger is
         * left out: it never runs here.
         */
        fun read(args: Map<*, *>): List<BackgroundTaskDeclaration> {
            val tasks =
                (args["tasks"] as? List<*>)?.takeIf { it.size <= BackgroundTasks.LIMIT }
                    ?: wrong("${BackgroundTasks.hostCall(BackgroundTasks.SET)} needs { tasks }, a list of at most ${BackgroundTasks.LIMIT}.")
            val names = mutableSetOf<String>()
            return tasks.mapNotNull { task ->
                val name = ((task as? Map<*, *>)?.get("name") as? String)?.takeIf(NAME::matches)
                val triggers = (task as? Map<*, *>)?.get("triggers") as? List<*>
                if (name == null || triggers == null) {
                    wrong("A background task needs { name, triggers }; a name is 1 to 64 letters, digits, \"-\" or \"_\".")
                }
                if (!names.add(name)) wrong("The background task $name is listed twice.")
                triggers.mapNotNull { interval(name, it) }.minOrNull()?.let { BackgroundTaskDeclaration(name, it) }
            }
        }

        private fun interval(name: String, trigger: Any?): Int? {
            val kind = (trigger as? Map<*, *>)?.get("kind") as? String ?: wrong("A trigger of the background task $name needs a kind.")
            if (kind != "interval") return null
            val minutes = (trigger["everyMinutes"] as? Number)?.toDouble()
            if (minutes == null || minutes % 1.0 != 0.0 || minutes.toInt() !in BackgroundTasks.MINUTES) {
                wrong("The interval of the background task $name must be ${BackgroundTasks.MINUTES.first} to ${BackgroundTasks.MINUTES.last} whole minutes.")
            }
            return minutes.toInt()
        }
    }
}

/** How a run of a task ended. */
enum class BackgroundTaskOutcome(val wire: String) {
    DONE("done"),

    /** The App said so, or failed. */
    FAILED("failed"),

    /** The App ran and did not answer in time. */
    TIMED_OUT("timedOut"),

    /**
     * Nothing the App did: no network, no answer from its instance, the
     * system or the user ended the run. The task stays due, and the App's
     * failures stay as they were.
     */
    SKIPPED("skipped"),
}

/** A registered task and what became of its runs. Times are Unix milliseconds. */
data class BackgroundTaskRecord(
    val name: String,
    val everyMinutes: Int,
    val registeredAt: Long,
    /** The start of the last run that counts for the interval. */
    val startedAt: Long? = null,
    /** When a run was last tried, counted or not. */
    val triedAt: Long? = null,
    /** Failed runs in a row. */
    val failures: Int = 0,
    /** The last run the App did, or failed to do. */
    val lastRun: Run? = null,
    /** While a run is under way: what a skipped one goes back to. */
    val previous: Previous? = null,
) {
    data class Run(val startedAt: Long, val endedAt: Long, val outcome: BackgroundTaskOutcome) {
        fun json(): Map<String, Any?> = mapOf("startedAt" to startedAt, "endedAt" to endedAt, "outcome" to outcome.wire)
    }

    data class Previous(val startedAt: Long?, val failures: Int)

    /**
     * The record while a run is under way, saved before the App starts: a
     * run that never ends (the App took the whole client down) has counted
     * as a failure, and is not tried again at once.
     */
    fun started(now: Long): BackgroundTaskRecord =
        copy(startedAt = now, triedAt = now, failures = failures + 1, previous = Previous(startedAt, failures))

    /** The record after the run under way, from [started] to [ended]. */
    fun finished(outcome: BackgroundTaskOutcome, started: Long, ended: Long): BackgroundTaskRecord {
        val before = previous ?: Previous(startedAt, failures)
        val over = copy(previous = null, triedAt = ended)
        if (outcome == BackgroundTaskOutcome.SKIPPED) return over.copy(startedAt = before.startedAt, failures = before.failures)
        return over.copy(
            startedAt = started,
            failures = if (outcome == BackgroundTaskOutcome.DONE) 0 else before.failures + 1,
            lastRun = Run(started, ended, outcome),
        )
    }

    fun json(): Map<String, Any?> =
        buildMap {
            put("name", name)
            put("everyMinutes", everyMinutes)
            put("registeredAt", registeredAt)
            startedAt?.let { put("startedAt", it) }
            triedAt?.let { put("triedAt", it) }
            if (failures != 0) put("failures", failures)
            lastRun?.let { put("lastRun", it.json()) }
            previous?.let { before -> put("previous", listOfNotNull(before.startedAt?.let { "startedAt" to it }, "failures" to before.failures).toMap()) }
        }

    companion object {
        /** As [json] wrote it; null for anything else. */
        fun from(value: Any?): BackgroundTaskRecord? =
            runCatching {
                val map = value as Map<*, *>
                fun long(from: Map<*, *>, key: String) = (from[key] as Number?)?.toLong()
                BackgroundTaskRecord(
                    map["name"] as String,
                    (map["everyMinutes"] as Number).toInt(),
                    long(map, "registeredAt")!!,
                    long(map, "startedAt"),
                    long(map, "triedAt"),
                    long(map, "failures")?.toInt() ?: 0,
                    (map["lastRun"] as Map<*, *>?)?.let { run ->
                        Run(long(run, "startedAt")!!, long(run, "endedAt")!!, BackgroundTaskOutcome.entries.first { it.wire == run["outcome"] })
                    },
                    (map["previous"] as Map<*, *>?)?.let { Previous(long(it, "startedAt"), long(it, "failures")!!.toInt()) },
                )
            }.getOrNull()

        /**
         * The App's tasks after it registered [declared], its whole list. A
         * name that stays keeps its times, so an App opened often is still
         * due in time; a new deployment is given a new start with its
         * failures.
         */
        fun merge(
            records: List<BackgroundTaskRecord>,
            declared: List<BackgroundTaskDeclaration>,
            newDeployment: Boolean,
            now: Long,
        ): List<BackgroundTaskRecord> =
            declared.map { task ->
                val kept = records.find { it.name == task.name }?.copy(everyMinutes = task.everyMinutes)
                when {
                    kept == null -> BackgroundTaskRecord(task.name, task.everyMinutes, now)
                    newDeployment -> kept.copy(failures = 0, previous = kept.previous?.copy(failures = 0))
                    else -> kept
                }
            }
    }
}

/**
 * When tasks run, the same on every phone: the cases both shells are tested
 * with are `clients/phone-core/fixtures/background-tasks/schedule.json`. Times
 * are milliseconds.
 */
object BackgroundSchedule {
    /** The longest one run takes, and the least time worth starting one in. */
    const val RUN_LIMIT = 25_000L
    const val LEAST_TIME = 10_000L

    /** How long an instance has to describe a task's App; one that takes longer does not answer. */
    const val ANSWER_LIMIT = 6_000L

    /** The failures in a row from which on each doubles the task's interval. */
    private const val FAILURES_BEFORE_SLOWER = 3

    /** The longest interval failures lead to, in minutes, unless the App asked for a longer one. */
    private const val SLOWEST = 1440

    /** A skipped task asks to be woken for no sooner than this, in minutes. */
    private const val SKIPPED_WAIT = 15

    private const val MINUTE = 60_000L

    data class Key(val instance: String, val appId: String, val name: String)

    /** One App's task, and whose it is. */
    data class Entry(val instance: String, val appId: String, val task: BackgroundTaskRecord) {
        val key: Key
            get() = Key(instance, appId, task.name)
    }

    private fun interval(task: BackgroundTaskRecord): Long {
        val doublings = task.failures - FAILURES_BEFORE_SLOWER + 1
        if (doublings <= 0) return task.everyMinutes * MINUTE
        // Past 10 doublings any interval is over the longest one.
        return minOf(task.everyMinutes shl minOf(doublings, 10), maxOf(SLOWEST, task.everyMinutes)) * MINUTE
    }

    /**
     * When the task is due: an interval after its last run began, or after
     * it was registered. A time that lies ahead comes from a clock that was
     * set back: it says nothing, and the task is due.
     */
    fun due(task: BackgroundTaskRecord, now: Long): Long {
        val last = task.startedAt ?: task.registeredAt
        return if (last > now) now else last + interval(task)
    }

    /**
     * The task to run now, with [left] to run it in, or null: of those due,
     * the one that waited longest since it was due or last tried. [tried]
     * had their turn in this window; [skipping] are the instances that did
     * not answer in it.
     */
    fun next(entries: List<Entry>, now: Long, left: Long, tried: Set<Key> = emptySet(), skipping: Set<String> = emptySet()): Entry? {
        if (left < LEAST_TIME) return null
        fun since(entry: Entry): Long {
            val due = due(entry.task, now)
            return maxOf(due, tried(entry.task, now) ?: due)
        }
        return entries
            .filter { due(it.task, now) <= now && it.key !in tried && it.instance !in skipping }
            .minWithOrNull(compareBy(::since, Entry::instance, Entry::appId, { it.task.name }))
    }

    /** When the task was last tried; a time ahead of the clock, which was set back since, says nothing. */
    private fun tried(task: BackgroundTaskRecord, now: Long): Long? = task.triedAt?.takeIf { it <= now }

    /** When the system should next give time, or null with no tasks: when the first is due, or a while after it was skipped. */
    fun wake(entries: List<Entry>, now: Long): Long? =
        entries.minOfOrNull { entry ->
            val due = due(entry.task, now)
            val tried = tried(entry.task, now)
            if (due > now || tried == null) maxOf(due, now) else maxOf(now, tried + SKIPPED_WAIT * MINUTE)
        }
}
