package dev.hatch.shell

import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * Where one App session's host calls block, apart from the instance's own
 * requests: [threads] at a time and [queued] waiting. A call beyond those is
 * refused at once (`RejectedExecutionException`, which the session answers
 * `resource_exhausted`), so an App that floods the host neither waits
 * without end nor holds up other Apps.
 */
fun hostCallExecutor(threads: Int = 4, queued: Int = 64): ThreadPoolExecutor =
    ThreadPoolExecutor(threads, threads, 30, TimeUnit.SECONDS, ArrayBlockingQueue(queued)).apply { allowCoreThreadTimeOut(true) }
